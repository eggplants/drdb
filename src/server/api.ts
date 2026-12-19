import { swaggerUI } from '@hono/swagger-ui'
import { OpenAPIHono, createRoute, type z } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { cors } from 'hono/cors'
import { SEARCH_CAPS, SEARCH_RATE } from './constants'
import type { Db } from './db'
import {
  getStats,
  getWork,
  listCircles,
  listCreators,
  listGenres,
  searchWorks,
  workFacets,
} from './repository'
import {
  CircleListSchema,
  CreatorListQuery,
  ErrorSchema,
  FacetQuery,
  FacetsSchema,
  ListQuery,
  NameCountListSchema,
  StatsSchema,
  WorkDetailSchema,
  WorkIdParam,
  WorkSearchQuery,
  WorkSearchResultSchema,
} from './schemas'
import { type Limiter, admitSearch } from './search-limit'

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { 'application/json': { schema } },
  description,
})

const badRequest = { 400: json(ErrorSchema, 'Invalid parameters') }
const SEARCH_RATE_TEXT = `${SEARCH_RATE.limit} searches in ${SEARCH_RATE.period} seconds`
const tooManySearches = { 429: json(ErrorSchema, `More than ${SEARCH_RATE_TEXT}`) }
/** A refused search is not an answer to keep: a later one may run. */
const refuseSearch = (c: Context) =>
  c.json({ error: 'too_many_searches' }, 429, {
    'Cache-Control': 'no-store',
    'Retry-After': String(SEARCH_RATE.period),
  })

const searchRoute = createRoute({
  method: 'get',
  path: '/works',
  tags: ['works'],
  summary: 'Search works',
  description: `Filters combine with AND. Repeat \`genre\` to require several tags (\`?genre=ASMR&genre=癒し\`), or set \`genre_mode=or\` to match any of them. A search counts at most ${SEARCH_CAPS.count} works and pages through no more (\`capped\`). One client may run ${SEARCH_RATE_TEXT}, \`/facets\` included.`,
  request: { query: WorkSearchQuery },
  responses: {
    200: json(WorkSearchResultSchema, 'Matching works'),
    ...badRequest,
    ...tooManySearches,
  },
})

const facetsRoute = createRoute({
  method: 'get',
  path: '/facets',
  tags: ['works'],
  summary: 'Genres and voice actors among matching works',
  description: `Takes the same filters as \`/works\`. Tags, voice actors and circles already in the filter are left out, so every entry narrows the search further. With more than ${SEARCH_CAPS.facets} matches, the counts cover the newest ${SEARCH_CAPS.facets} (\`sampled\`).`,
  request: { query: FacetQuery },
  responses: { 200: json(FacetsSchema, 'Facet counts'), ...badRequest, ...tooManySearches },
})

const workRoute = createRoute({
  method: 'get',
  path: '/works/{id}',
  tags: ['works'],
  summary: 'Get a work',
  request: { params: WorkIdParam },
  responses: {
    200: json(WorkDetailSchema, 'The work'),
    404: json(ErrorSchema, 'No such work'),
    ...badRequest,
  },
})

const genresRoute = createRoute({
  method: 'get',
  path: '/genres',
  tags: ['lists'],
  summary: 'List genre tags',
  request: { query: ListQuery },
  responses: { 200: json(NameCountListSchema, 'Genres, most common first'), ...badRequest },
})

const creatorsRoute = createRoute({
  method: 'get',
  path: '/creators',
  tags: ['lists'],
  summary: 'List creators',
  request: { query: CreatorListQuery },
  responses: { 200: json(NameCountListSchema, 'Creators, most prolific first'), ...badRequest },
})

const circlesRoute = createRoute({
  method: 'get',
  path: '/circles',
  tags: ['lists'],
  summary: 'List circles',
  request: { query: ListQuery },
  responses: { 200: json(CircleListSchema, 'Circles, most prolific first'), ...badRequest },
})

const statsRoute = createRoute({
  method: 'get',
  path: '/stats',
  tags: ['lists'],
  summary: 'Snapshot statistics',
  responses: { 200: json(StatsSchema, 'Statistics') },
})

interface ApiOptions {
  /** Serves the OpenAPI document at `/openapi.json` and Swagger UI at `/docs`. */
  docs?: boolean
  /** Counts each client's searches (`admitSearch`); without one, none is refused. */
  limiter?: () => Limiter | undefined
}

/** The public JSON API, meant to be mounted at `/api`. */
export function createApi(getDb: () => Db, { docs = false, limiter }: ApiOptions = {}) {
  const api = new OpenAPIHono({
    defaultHook: (result, c) =>
      result.success
        ? undefined
        : c.json(
            {
              error: 'invalid_request',
              issues: result.error.issues.map(issue => ({
                path: issue.path.join('.'),
                message: issue.message,
              })),
            },
            400,
          ),
  })

  api.use('*', cors({ origin: '*', allowMethods: ['GET', 'HEAD', 'OPTIONS'] }))
  // The snapshot changes once a month at most
  api.use('*', async (c, next) => {
    await next()
    if (c.res.status === 200) c.header('Cache-Control', 'public, max-age=3600')
  })

  // Only a search that is about to query the database is counted: a refused
  // request (400) never gets here
  const admits = (c: Context) => admitSearch(limiter?.(), c.req.raw)

  api.openapi(searchRoute, async c => {
    if (!(await admits(c))) return refuseSearch(c)
    return c.json(await searchWorks(getDb(), c.req.valid('query')), 200)
  })
  api.openapi(facetsRoute, async c => {
    if (!(await admits(c))) return refuseSearch(c)
    const { limit, ...filter } = c.req.valid('query')
    return c.json(await workFacets(getDb(), filter, limit), 200)
  })
  api.openapi(workRoute, async c => {
    const work = await getWork(getDb(), c.req.valid('param').id)
    return work ? c.json(work, 200) : c.json({ error: 'not_found' }, 404)
  })
  api.openapi(genresRoute, async c => c.json(await listGenres(getDb(), c.req.valid('query')), 200))
  api.openapi(creatorsRoute, async c => {
    const { role, ...options } = c.req.valid('query')
    return c.json(await listCreators(getDb(), role, options), 200)
  })
  api.openapi(circlesRoute, async c =>
    c.json(await listCircles(getDb(), c.req.valid('query')), 200),
  )
  api.openapi(statsRoute, async c => c.json(await getStats(getDb()), 200))

  if (docs) {
    api.doc31('/openapi.json', {
      openapi: '3.1.0',
      info: {
        title: 'drdb API',
        version: '1.0.0',
        description:
          'Search API over the dojinvoice_db snapshot of DLsite doujin voice works, with the review articles of 同人音声の部屋 from doonroom_db: their text is searchable, but only their links and scores are returned. Not affiliated with DLsite or 同人音声の部屋.',
        license: { name: 'MIT' },
      },
      servers: [{ url: '/api' }],
      tags: [
        { name: 'works', description: 'Search and read works' },
        { name: 'lists', description: 'Tag, creator and circle lists' },
      ],
    })
    api.get('/docs', swaggerUI({ url: '/api/openapi.json', title: 'drdb API' }))
  }

  // Keep unknown /api paths away from the Astro 404 page
  api.all('*', c => c.json({ error: 'not_found' }, 404))
  api.onError((err, c) => {
    console.error(err)
    return c.json({ error: 'internal_error' }, 500)
  })

  return api
}
