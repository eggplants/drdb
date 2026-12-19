import { describe, expect, test } from 'bun:test'
import { AGE_COOKIE, ageSetting, savedAges } from '../src/server/age-setting'

const ORIGIN = 'https://drdb.test'

/** The header's form, sent to `site` as a browser sends it from a page of `origin`, if any. */
const post = async (fields: [string, string][], origin: string | null = ORIGIN, site = ORIGIN) =>
  await ageSetting.request(`${site}/`, {
    method: 'POST',
    body: new URLSearchParams(fields),
    headers: origin === null ? {} : { Origin: origin },
  })

/** The value that a response saves in the cookie. */
const saved = (res: Response) =>
  new RegExp(`^${AGE_COOKIE}=([^;]*)`).exec(res.headers.get('Set-Cookie') ?? '')?.[1]

describe('savedAges', () => {
  test('is all ages alone without a cookie', () => {
    expect(savedAges(undefined)).toEqual(['general'])
  })

  test('is the categories of the cookie, in their own order', () => {
    expect(savedAges('r18')).toEqual(['r18'])
    expect(savedAges('general.r15.r18')).toEqual(['general', 'r15', 'r18'])
    expect(savedAges('r18.general')).toEqual(['general', 'r18'])
  })

  test('leaves out what is not a category, and is the default without one', () => {
    expect(savedAges('r18.adult')).toEqual(['r18'])
    expect(savedAges('adult')).toEqual(['general'])
    expect(savedAges('')).toEqual(['general'])
  })
})

describe('POST /age', () => {
  test('saves the chosen categories and returns to the page', async () => {
    const res = await post([
      ['age', 'r15'],
      ['age', 'r18'],
      ['back', '/works/RJ01000001'],
    ])
    expect(res.status).toBe(303)
    expect(res.headers.get('Location')).toBe('/works/RJ01000001')
    expect(saved(res)).toBe('r15.r18')
    const cookie = res.headers.get('Set-Cookie') ?? ''
    for (const attribute of ['Max-Age=31536000', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax']) {
      expect(cookie).toContain(attribute)
    }
    expect(savedAges(saved(res))).toEqual(['r15', 'r18'])
  })

  test('saves one category', async () => {
    expect(saved(await post([['age', 'r18']]))).toBe('r18')
  })

  test('saves the default when no category is chosen', async () => {
    expect(saved(await post([['back', '/']]))).toBe('general')
    expect(saved(await post([['age', 'adult']]))).toBe('general')
  })

  test('returns to a search with its conditions', async () => {
    const back = `/?genre=${encodeURIComponent('癒し')}&sort=newest`
    const res = await post([
      ['age', 'general'],
      ['back', back],
    ])
    expect(res.headers.get('Location')).toBe(back)
  })

  test('returns to no other site', async () => {
    const elsewhere = ['//evil.example/', '/\\evil.example/', 'https://evil.example/', 'works', '']
    const responses = await Promise.all(elsewhere.map(back => post([['back', back]])))
    for (const res of responses) {
      expect(res.status).toBe(303)
      expect(res.headers.get('Location')).toBe('/')
    }
    expect((await post([['age', 'r18']])).headers.get('Location')).toBe('/')
  })

  test("refuses another site's form", async () => {
    const responses = await Promise.all([
      post([['age', 'r18']], 'https://evil.example'),
      post([['age', 'r18']], null),
    ])
    for (const res of responses) {
      expect(res.status).toBe(403)
      expect(res.headers.get('Set-Cookie')).toBeNull()
    }
  })

  test('keeps the cookie from plain HTTP only where the site is served so', async () => {
    const local = 'http://localhost:4321'
    const res = await post([['age', 'r18']], local, local)
    expect(saved(res)).toBe('r18')
    expect(res.headers.get('Set-Cookie')).not.toContain('Secure')
  })
})
