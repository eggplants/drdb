import { astro } from 'astro/hono'
import { env } from 'cloudflare:workers'
import { Hono } from 'hono'
import { cache } from 'hono/cache'
import { secureHeaders } from 'hono/secure-headers'
import { ageSetting } from './server/age-setting'
import { createApi } from './server/api'
import { db, searchLimiter } from './server/context'

/**
 * The Worker's request handler (Astro advanced routing): the JSON API under
 * /api, with its OpenAPI document and Swagger UI in development only, the
 * header's form of age categories at /age, then Astro's own pipeline for the
 * pages.
 *
 * The Cloudflare adapter calls this with the request alone, so bindings come
 * from `cloudflare:workers` rather than Hono's `c.env`, and `c.executionCtx`
 * is unavailable.
 */
const app = new Hono()

app.use(secureHeaders({ crossOriginEmbedderPolicy: false }))

app.get('/healthcheck', async c => {
  await env.DB.prepare('SELECT 1 FROM work LIMIT 1').first()
  return c.text('ok')
})

// API answers change only when the data is reimported, so each data center
// keeps them for an hour. Pages are not cached: they name build-hashed assets
// that a deploy removes. A search answered from here is not counted as one
// (`searchLimiter`), and only answers of status 200 are kept.
if (import.meta.env.PROD) {
  app.use('/api/*', cache({ cacheName: 'drdb-api', wait: true, onCacheNotAvailable: false }))
}

app.route('/api', createApi(db, { docs: import.meta.env.DEV, limiter: searchLimiter }))

app.route('/age', ageSetting)

app.use(astro())

export default app
