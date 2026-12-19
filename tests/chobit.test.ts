import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { chobitEmbeds, parseChobitEmbeds } from '../src/server/chobit'

const work = {
  work_id: 'bxmir',
  dlsite_work_id: 'RJ378019',
  url: 'https://chobit.cc/bxmir/i9buquxf',
  embed_url: 'https://chobit.cc/embed/bxmir/i9buquxf?dlsite=1',
  file_type: 'audio',
  embed_width: 740,
  embed_height: 215,
}

test('reads the players in an answer of DLsite', () => {
  expect(parseChobitEmbeds({ count: 1, works: [work] })).toEqual([
    { url: 'https://chobit.cc/embed/bxmir/i9buquxf?dlsite=1', width: 740, height: 215 },
  ])
  expect(parseChobitEmbeds({ count: 0, works: [] })).toEqual([])
})

test('frames only the player of chobit.cc', () => {
  const urls = [
    'https://chobit.cc.example.com/embed/x',
    'http://chobit.cc/embed/x',
    'https://chobit.cc/bxmir/i9buquxf',
    'javascript:alert(1)',
  ]
  for (const embed_url of urls) {
    expect([embed_url, parseChobitEmbeds({ works: [{ ...work, embed_url }] })]).toEqual([
      embed_url,
      [],
    ])
  }
})

test('refuses an answer of another shape', () => {
  for (const answer of [null, 'html', {}, { works: [{ ...work, embed_width: '740' }] }])
    expect(parseChobitEmbeds(answer)).toBeNull()
})

/** Makes `fetch` answer once with `body` as JSON. */
const answer = (body: unknown, status = 200) =>
  spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(body, { status }))

describe('chobitEmbeds', () => {
  // Bun has no Cache API: a map stands in for the Worker's
  const stored = new Map<string, Response>()
  const cache = {
    match: async (key: string) => stored.get(key)?.clone(),
    put: async (key: string, response: Response) => {
      stored.set(key, response)
    },
  }
  beforeEach(() => {
    stored.clear()
    Object.assign(globalThis, { caches: { open: async () => cache } })
    spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => {
    mock.restore()
    Reflect.deleteProperty(globalThis, 'caches')
  })

  test('asks DLsite once, then reads the cache', async () => {
    const fetched = answer({ count: 1, works: [work] })
    const players = [
      { url: 'https://chobit.cc/embed/bxmir/i9buquxf?dlsite=1', width: 740, height: 215 },
    ]
    expect(await chobitEmbeds('RJ378019')).toEqual(players)
    expect(await chobitEmbeds('RJ378019')).toEqual(players)
    expect(fetched).toHaveBeenCalledTimes(1)
    expect(fetched).toHaveBeenCalledWith(
      'https://www.dlsite.com/api/product/fetchChobitEmbed/RJ378019',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  test('keeps that a work has no player', async () => {
    const fetched = answer({ count: 0, works: [] })
    expect(await chobitEmbeds('RJ000001')).toEqual([])
    expect(await chobitEmbeds('RJ000001')).toEqual([])
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  test('goes without the player, and keeps nothing, when DLsite fails', async () => {
    answer({ error: 'forbidden' }, 403)
    expect(await chobitEmbeds('RJ378019')).toEqual([])
    answer({ unexpected: true })
    expect(await chobitEmbeds('RJ378019')).toEqual([])
    spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html></html>'))
    expect(await chobitEmbeds('RJ378019')).toEqual([])
    spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('timed out', 'TimeoutError'))
    expect(await chobitEmbeds('RJ378019')).toEqual([])
    expect(stored.size).toBe(0)
  })
})
