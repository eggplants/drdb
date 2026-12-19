import { Hono } from 'hono'
import { setCookie } from 'hono/cookie'
import { csrf } from 'hono/csrf'
import { AGE_CATEGORIES, type AgeCategory } from './constants'

/**
 * The age categories a visitor is shown, chosen in the header of every page
 * (`Base.astro`). A cookie keeps them, since the server needs them to render
 * a search. The search page takes them from it and not from its query
 * string; the API takes its `age` parameter and reads no cookie.
 */

/** The cookie: the chosen categories, joined by `SEPARATOR`. */
export const AGE_COOKIE = 'drdb-age'
const SEPARATOR = '.'
/** How long the cookie is kept, in seconds. Browsers allow 400 days at most. */
const YEAR = 60 * 60 * 24 * 365
/** What a visitor who has chosen nothing is shown. */
const DEFAULT_AGES: readonly AgeCategory[] = ['general']

/**
 * The categories among `values`, in their own order. Without one, the
 * default: an empty list would be every category, as the API's `age` is.
 */
const chosen = (values: readonly unknown[]): AgeCategory[] => {
  const ages = AGE_CATEGORIES.filter(age => values.includes(age))
  return ages.length > 0 ? ages : [...DEFAULT_AGES]
}

/** The age categories that the cookie's value holds. */
export const savedAges = (cookie: string | undefined) => chosen(cookie?.split(SEPARATOR) ?? [])

/**
 * Saves the categories that the header's form sends as `age`, then returns to
 * `back`, the page the form was on. Meant to be mounted at `/age`.
 *
 * `csrf()` refuses the form of another site, which could otherwise choose a
 * visitor's categories for them.
 */
export const ageSetting = new Hono().post('/', csrf(), async c => {
  const { age, back } = await c.req.parseBody({ all: true })
  const here = new URL(c.req.url)
  setCookie(c, AGE_COOKIE, chosen([age].flat()).join(SEPARATOR), {
    path: '/',
    maxAge: YEAR,
    sameSite: 'Lax',
    httpOnly: true,
    secure: here.protocol === 'https:',
  })
  // A path of this site only: `//host` and `/\host` would name another one
  const url = new URL(typeof back === 'string' && back.startsWith('/') ? back : '/', here)
  return c.redirect(url.origin === here.origin ? `${url.pathname}${url.search}` : '/', 303)
})
