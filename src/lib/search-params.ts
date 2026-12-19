/**
 * The search page keeps its state in the query string, so every link that
 * refines a search is the current URL with one value changed. The age
 * categories alone are not there: a cookie keeps them for every search
 * (`src/server/age-setting.ts`).
 */

/** Query keys that hold lists (`?genre=a&genre=b`). */
const LIST_KEYS = new Set(['genre', 'exclude_genre', 'voice_actor'])

/** `URLSearchParams` as the object the zod query schemas take. */
export function toQueryObject(params: URLSearchParams): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {}
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key)
    query[key] = LIST_KEYS.has(key) ? values : (values.at(-1) ?? '')
  }
  return query
}

const href = (params: URLSearchParams) => {
  const search = params.toString()
  return search ? `/?${search}` : '/'
}

/** Drops blank values and the page number: a changed search starts over. */
const base = (params: URLSearchParams) => {
  const next = new URLSearchParams()
  for (const [key, value] of params) {
    if (value.trim() !== '' && key !== 'page') next.append(key, value)
  }
  return next
}

export const withValue = (params: URLSearchParams, key: string, value: string) => {
  const next = base(params)
  if (!next.getAll(key).includes(value)) next.append(key, value)
  return href(next)
}

export const withoutValue = (params: URLSearchParams, key: string, value: string) => {
  const next = base(params)
  const kept = next.getAll(key).filter(v => v !== value)
  next.delete(key)
  for (const v of kept) next.append(key, v)
  return href(next)
}

export const withPage = (params: URLSearchParams, page: number) => {
  const next = base(params)
  if (page > 1) next.set('page', String(page))
  return href(next)
}

/** A search for one value alone, as linked from a work's tags and credits. */
export const searchFor = (key: string, value: string) => href(new URLSearchParams({ [key]: value }))
