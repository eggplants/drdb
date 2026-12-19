import { describe, expect, test } from 'bun:test'
import { createApi } from '../src/server/api'
import { SEARCH_RATE } from '../src/server/constants'
import { createFixtureDb } from './fixture'
import { countingLimiter, from } from './limiter'

const db = createFixtureDb()
const api = createApi(() => db)
const get = (path: string) => api.request(path)
const getJson = async (path: string) => {
  const res = await get(path)
  return { status: res.status, body: await res.json<Record<string, unknown>>(), res }
}

describe('/works', () => {
  test('accepts a single genre', async () => {
    const { status, body } = await getJson(`/works?genre=${encodeURIComponent('癒し')}`)
    expect(status).toBe(200)
    expect(body.total).toBe(2)
  })

  test('accepts repeated genres, including ones with a slash', async () => {
    const qs = new URLSearchParams([
      ['genre', 'ASMR'],
      ['genre', 'バイノーラル/ダミヘ'],
      ['genre', '癒し'],
    ])
    const { status, body } = await getJson(`/works?${qs}`)
    expect(status).toBe(200)
    expect((body.items as { product_id: string }[]).map(w => w.product_id)).toEqual(['RJ01000002'])
  })

  test('ignores blank form fields', async () => {
    const { status, body } = await getJson('/works?q=&genre=&min_price=&sort=&page=')
    expect(status).toBe(200)
    expect(body.total).toBe(4)
  })

  test('rejects invalid parameters', async () => {
    const invalid = [
      'sort=random',
      'per_page=101',
      'page=0',
      'age=adult',
      'released_from=2026',
      'min_review_rating=11',
      'max_review_rating=-1',
      'min_review_rating=8.5',
    ]
    for (const { status, body } of await Promise.all(invalid.map(qs => getJson(`/works?${qs}`)))) {
      expect(status).toBe(400)
      expect(body.error).toBe('invalid_request')
    }
    const tooMany = Array.from({ length: 11 }, (_, i) => `genre=g${i}`).join('&')
    expect((await get(`/works?${tooMany}`)).status).toBe(400)
  })

  test('rejects terms of one character', async () => {
    const short = ['q=姉', 'q=耳 かき', 'q=😀', 'q=ｶﾞ', 'review_q=姉'].map(
      qs => `/works?${qs.replace(/=(.*)/, (_, v: string) => `=${encodeURIComponent(v)}`)}`,
    )
    short.push(`/facets?q=${encodeURIComponent('姉')}`)
    for (const { status, body } of await Promise.all(short.map(path => getJson(path)))) {
      expect(status).toBe(400)
      expect(body.error).toBe('invalid_request')
    }
    const { status } = await getJson(`/works?q=${encodeURIComponent('耳かき 声優')}`)
    expect(status).toBe(200)
  })

  test('allows cross-origin requests and caching', async () => {
    const res = await api.request('/works', { headers: { Origin: 'https://example.com' } })
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600')
  })
})

describe('/works/{id}', () => {
  test('returns a work', async () => {
    const { status, body } = await getJson('/works/RJ01000001')
    expect(status).toBe(200)
    expect(body.product_id).toBe('RJ01000001')
  })

  test('gives the link and score of a review article, not its text', async () => {
    const { body } = await getJson('/works/RJ01000001')
    expect(body.reviews).toEqual([{ url: 'https://doonroom.blog.jp/archives/101.html', rating: 9 }])
    expect(JSON.stringify(body)).not.toContain('カウントダウン')
    const found = await getJson(`/works?review_q=${encodeURIComponent('カウントダウン')}`)
    expect(found.body.total).toBe(1)
  })

  test('returns 404 for an unknown work', async () => {
    const { status, body, res } = await getJson('/works/RJ99999999')
    expect(status).toBe(404)
    expect(body.error).toBe('not_found')
    expect(res.headers.get('Cache-Control')).toBeNull()
  })

  test('rejects a malformed ID', async () => {
    expect((await get('/works/hello')).status).toBe(400)
  })
})

test('/facets', async () => {
  const { status, body } = await getJson('/facets?genre=ASMR&limit=1')
  expect(status).toBe(200)
  expect(body).toEqual({
    works: 3,
    sampled: false,
    genres: [{ name: 'バイノーラル/ダミヘ', count: 2 }],
    voice_actors: [{ name: '声優A', count: 2 }],
    circles: [{ name: 'サークルA', maker_id: 'RG00001', count: 2 }],
  })
})

type Ask = (path: string, address: string) => Promise<Response>
const statusesOf = async (ask: Ask, paths: string[], address: string) =>
  (await Promise.all(paths.map(path => ask(path, address)))).map(res => res.status)
/** The API with a limiter that allows each client `limit` searches. */
const limitedTo = (limit: number) => {
  const { limiter, counts } = countingLimiter(limit)
  const limited = createApi(() => db, { limiter: () => limiter })
  const ask: Ask = async (path, address) => limited.request(path, from(address))
  const statuses = (paths: string[], address: string) => statusesOf(ask, paths, address)
  return { counts, ask, statuses }
}

describe('the search limiter', () => {
  test('refuses a client past its rate /works and /facets, which count together', async () => {
    const { ask, statuses } = limitedTo(2)
    expect((await ask('/works', '203.0.113.7')).status).toBe(200)
    expect((await ask('/facets', '203.0.113.7')).status).toBe(200)
    const refused = await Promise.all(
      ['/works', '/facets', '/works?genre=ASMR'].map(path => ask(path, '203.0.113.7')),
    )
    for (const res of refused) {
      expect(res.status).toBe(429)
      expect(res.headers.get('Retry-After')).toBe(String(SEARCH_RATE.period))
      expect(res.headers.get('Cache-Control')).toBe('no-store')
    }
    expect(await Promise.all(refused.map(res => res.json<unknown>()))).toEqual(
      refused.map(() => ({ error: 'too_many_searches' })),
    )
    expect(await statuses(['/works'], '203.0.113.8')).toEqual([200])
  })

  test('leaves what is not a search alone', async () => {
    const { counts, statuses } = limitedTo(1)
    expect(await statuses(['/works'], '203.0.113.7')).toEqual([200])
    expect(await statuses(['/works'], '203.0.113.7')).toEqual([429])
    const others = ['/works/RJ01000001', '/genres', '/creators', '/circles', '/stats']
    expect(await statuses(others, '203.0.113.7')).toEqual(others.map(() => 200))
    expect([...counts]).toEqual([['203.0.113.7', 1]])
  })

  test('does not count a request refused as invalid', async () => {
    const { counts, statuses } = limitedTo(1)
    const invalid = ['/works?sort=random', '/facets?limit=0']
    expect(await statuses(invalid, '203.0.113.7')).toEqual([400, 400])
    expect(counts.size).toBe(0)
    expect(await statuses(['/works'], '203.0.113.7')).toEqual([200])
  })

  test('refuses nobody when the Worker has none', async () => {
    const unlimited = createApi(() => db, { limiter: () => undefined })
    const ask: Ask = async (path, address) => unlimited.request(path, from(address))
    expect(await statusesOf(ask, ['/works', '/works', '/facets'], '203.0.113.7')).toEqual([
      200, 200, 200,
    ])
  })
})

test('lists', async () => {
  expect((await getJson('/genres?q=asmr')).body).toEqual({
    total: 1,
    items: [{ name: 'ASMR', count: 3 }],
  })
  expect((await getJson('/creators?q=声優&limit=1')).body).toEqual({
    total: 3,
    items: [{ name: '声優A', count: 2 }],
  })
  expect((await getJson('/creators?role=scenario')).body.total).toBe(1)
  expect((await getJson('/circles')).body.items).toContainEqual({
    name: 'サークルA',
    maker_id: 'RG00001',
    count: 2,
  })
  expect((await getJson('/stats')).body.works).toBe(4)
})

test('serves the OpenAPI document and Swagger UI only when asked to', async () => {
  expect((await getJson('/openapi.json')).status).toBe(404)
  expect((await getJson('/docs')).status).toBe(404)

  const docs = createApi(() => db, { docs: true })
  const res = await docs.request('/openapi.json')
  expect(res.status).toBe(200)
  const body = await res.json<Record<string, unknown>>()
  expect(body.openapi).toBe('3.1.0')
  const paths = body.paths as Record<string, { get: { parameters?: unknown[] } }>
  expect(Object.keys(paths).toSorted()).toEqual([
    '/circles',
    '/creators',
    '/facets',
    '/genres',
    '/stats',
    '/works',
    '/works/{id}',
  ])
  const params = paths['/works']?.get.parameters as { name: string }[]
  // Swagger UI sends `?genre=a&genre=b` only for an exploded form-style array
  expect(params.find(p => p.name === 'genre')).toMatchObject({
    schema: { type: 'array', items: { type: 'string' } },
    in: 'query',
    style: 'form',
    explode: true,
  })
  expect(params.find(p => p.name === 'age')).toMatchObject({
    schema: { type: 'array', items: { type: 'string', enum: ['general', 'r15', 'r18'] } },
  })

  const ui = await docs.request('/docs')
  expect(ui.status).toBe(200)
  expect(await ui.text()).toContain('/api/openapi.json')
})

test('returns JSON 404 for unknown paths', async () => {
  const { status, body } = await getJson('/nope')
  expect(status).toBe(404)
  expect(body.error).toBe('not_found')
})
