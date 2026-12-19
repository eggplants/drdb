import {
  AGE_CATEGORIES,
  AGE_CODES,
  type AgeCategory,
  type CreatorRole,
  LIMITS,
  REVIEW_RATING,
  SEARCH_CAPS,
  type SearchCaps,
  type Sort,
} from './constants'
import { type Db, type Param, type Query, sql } from './db'
import type {
  Circle,
  Facets,
  NameCount,
  Review,
  Stats,
  WorkDetail,
  WorkFilter,
  WorkSearch,
  WorkSearchResult,
  WorkSummary,
} from './schemas'
import {
  ALL_TOKEN,
  REVIEWED_TOKEN,
  ageToken,
  genreToken,
  keywordMatch,
  normalizeText,
  reviewMatch,
  reviewRatingToken,
  tagMatch,
  voiceActorToken,
} from './search-index'

/** A row of the serving `work` table; JSON columns are still strings. */
interface WorkRow {
  product_id: string
  work_name: string
  circle: string | null
  maker_id: string | null
  age_category: number | null
  work_image: string | null
  work_url: string
  regist_date: string | null
  price: number | null
  official_price: number | null
  discount_rate: number | null
  dl_count: number | null
  wishlist_count: number | null
  rate_average: number | null
  rate_count: number | null
  review_count: number | null
  genres: string
  voice_actors: string
}

interface WorkDetailRow extends WorkRow {
  site_id: string | null
  series: string | null
  description: string | null
  file_size: string | null
  file_size_bytes: number | null
  stat_fetched_at: string | null
  creators: string
  file_formats: string
  events: string
  sample_images: string
}

const SUMMARY_COLUMNS = `
  w.product_id, w.work_name, w.circle, w.maker_id, w.age_category, w.work_image, w.work_url,
  w.regist_date, w.price, w.official_price, w.discount_rate, w.dl_count, w.wishlist_count,
  w.rate_average, w.rate_count, w.review_count, w.genres, w.voice_actors`

/**
 * Ties are broken by product ID so that pages never overlap. SQLite puts
 * NULLs first in ascending and last in descending order, which suits every
 * order but `price_asc`. Each has an index; `work.id` follows the newest
 * first too (`orderBy`).
 */
const ORDER_BY: Record<Sort, string> = {
  newest: 'w.regist_date DESC, w.product_id DESC',
  oldest: 'w.regist_date ASC, w.product_id ASC',
  downloads: 'w.dl_count DESC, w.product_id DESC',
  rating: 'w.rate_average DESC, w.rate_count DESC, w.product_id DESC',
  reviews: 'w.review_count DESC, w.product_id DESC',
  wishlist: 'w.wishlist_count DESC, w.product_id DESC',
  price_asc: 'w.price ASC NULLS LAST, w.product_id ASC',
  price_desc: 'w.price DESC, w.product_id DESC',
}

type DateSort = 'newest' | 'oldest'
const byDate = (sort: Sort): sort is DateSort => sort === 'newest' || sort === 'oldest'

/** The orders of `ORDER_BY` but by date, as columns; missing values come last in each. */
const SORT_KEYS: Record<Exclude<Sort, DateSort>, [keyof WorkRow, 'asc' | 'desc'][]> = {
  downloads: [
    ['dl_count', 'desc'],
    ['product_id', 'desc'],
  ],
  rating: [
    ['rate_average', 'desc'],
    ['rate_count', 'desc'],
    ['product_id', 'desc'],
  ],
  reviews: [
    ['review_count', 'desc'],
    ['product_id', 'desc'],
  ],
  wishlist: [
    ['wishlist_count', 'desc'],
    ['product_id', 'desc'],
  ],
  price_asc: [
    ['price', 'asc'],
    ['product_id', 'asc'],
  ],
  price_desc: [
    ['price', 'desc'],
    ['product_id', 'desc'],
  ],
}

/** Whether `rows` follow a sort order other than by date (see `SORT_KEYS`). */
function inOrder(rows: readonly WorkRow[], sort: Exclude<Sort, DateSort>) {
  const compare = (a: WorkRow, b: WorkRow) => {
    for (const [column, direction] of SORT_KEYS[sort]) {
      const x = a[column]
      const y = b[column]
      if (x === y) continue
      if (x === null) return 1
      if (y === null) return -1
      return (x < y ? -1 : 1) * (direction === 'asc' ? 1 : -1)
    }
    return 0
  }
  return rows.every((row, i) => i === 0 || compare(rows[i - 1] ?? row, row) <= 0)
}

const PRODUCT_ID = /^[A-Z]{2}\d{6,8}$/i

/** The strings of a JSON array column (`genres`, `events`, …). */
const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

const parseList = (json: string) => stringList(JSON.parse(json))

const ageName = (code: number | null): AgeCategory | null =>
  AGE_CATEGORIES.find(age => AGE_CODES[age] === code) ?? null

const splitTerms = (q: string | undefined) =>
  [
    ...new Set(
      normalizeText(q ?? '')
        .split(/\s+/)
        .filter(Boolean),
    ),
  ].slice(0, LIMITS.terms)

export const isEmptyFilter = (f: WorkFilter) =>
  !f.q &&
  !f.genre?.length &&
  !f.exclude_genre?.length &&
  !f.voice_actor?.length &&
  !f.circle &&
  !f.maker_id &&
  !f.age?.length &&
  f.min_price === undefined &&
  f.max_price === undefined &&
  !f.released_from &&
  !f.released_to &&
  !f.reviewed &&
  !f.review_q &&
  f.min_review_rating === undefined &&
  f.max_review_rating === undefined

/**
 * How a filter finds its works. `match` is the FTS5 query of `work_fts` that
 * they all match (`search-index.ts`); `conditions` are the rest, over
 * `work w`. `narrow` conditions hold for few works, which are then read
 * first: a circle or a product ID always (`planFilter`), others when counted
 * so (`narrowed`).
 */
interface Plan {
  match: string | undefined
  conditions: Query
  narrow: boolean
  /**
   * The release date range as bounds on `work.id`, which numbers the works
   * newest first, for the index to skip the rest of its matches.
   */
  ids: Query
  /**
   * Set when the conditions are a price range, a release date range or both,
   * and no more (`ranged`). One of them alone is the other for every work, and
   * is read so only without a match: ahead of one, `narrowed` counts it.
   */
  ranges: Ranges | undefined
}

interface Ranges {
  /** The price range, over `work w`. Without one, a work has any price, or none. */
  price: Query | undefined
  /**
   * Columns `newest` and `oldest`: the ids of the first and the last work of
   * the date range or, without one, of every work.
   */
  span: Query
  /** Which of the two has fewer works, where that is known: the one that is alone. */
  smaller: 'price' | 'date' | undefined
}

const all = (parts: readonly string[]) => parts.join(' AND ')
const any = (parts: readonly string[]) => `(${parts.join(' OR ')})`

/** The id of the oldest, and of the newest, work that `dated` holds for, a condition on `regist_date`. */
const oldestId = (dated: string) =>
  `(SELECT id FROM work WHERE ${dated} ORDER BY regist_date, product_id LIMIT 1)`
const newestId = (dated: string) =>
  `(SELECT id FROM work WHERE ${dated} ORDER BY regist_date DESC, product_id DESC LIMIT 1)`
/** Holds for every work with a release date. */
const DATED = "regist_date >= ''"
/** The ids of the first and the last of every work, with a release date or without. */
const EVERY_WORK = '(SELECT min(id) FROM work) AS newest, (SELECT max(id) FROM work) AS oldest'

function planFilter(f: WorkFilter): Plan {
  const required: string[] = []
  const clauses: string[] = []
  const params: Param[] = []
  let narrow = Boolean(f.circle || f.maker_id)

  for (const term of splitTerms(f.q)) {
    if (PRODUCT_ID.test(term)) {
      narrow = true
      clauses.push('w.product_id = ?')
      params.push(term.toUpperCase())
    } else {
      const match = keywordMatch(term)
      if (match) required.push(match)
    }
  }

  const genres = (f.genre ?? []).map(name => tagMatch(genreToken(name)))
  if (genres.length > 0) required.push(f.genre_mode === 'or' ? any(genres) : all(genres))
  required.push(...(f.voice_actor ?? []).map(name => tagMatch(voiceActorToken(name))))
  const ages = f.age ?? []
  if (ages.length > 0 && ages.length < AGE_CATEGORIES.length) {
    required.push(any(ages.map(age => tagMatch(ageToken(AGE_CODES[age])))))
  }
  if (f.reviewed) required.push(tagMatch(REVIEWED_TOKEN))
  for (const term of splitTerms(f.review_q)) {
    const match = reviewMatch(term)
    if (match) required.push(match)
  }
  if (f.min_review_rating !== undefined || f.max_review_rating !== undefined) {
    const lowest = f.min_review_rating ?? REVIEW_RATING.min
    const ratings = Array.from(
      { length: Math.max(0, (f.max_review_rating ?? REVIEW_RATING.max) - lowest + 1) },
      (_, i) => lowest + i,
    )
    if (ratings.length > 0) required.push(any(ratings.map(r => tagMatch(reviewRatingToken(r)))))
    // A range with no score in it holds for no work, as one of prices does
    else clauses.push('0')
  }
  const excluded = (f.exclude_genre ?? []).map(name => tagMatch(genreToken(name)))

  if (f.circle) {
    clauses.push('w.circle = ?')
    params.push(f.circle)
  }
  if (f.maker_id) {
    clauses.push('w.maker_id = ?')
    params.push(f.maker_id)
  }
  const others = clauses.length
  const prices: string[] = []
  const priceParams: Param[] = []
  if (f.min_price !== undefined) {
    prices.push('w.price >= ?')
    priceParams.push(f.min_price)
  }
  if (f.max_price !== undefined) {
    prices.push('w.price <= ?')
    priceParams.push(f.max_price)
  }
  clauses.push(...prices)
  params.push(...priceParams)
  // regist_date is `YYYY-MM-DD HH:MM:SS`, so plain string comparison works
  const bounds: string[] = []
  const boundParams: Param[] = []
  let oldest = sql(oldestId(DATED))
  let newest = sql(newestId(DATED))
  if (f.released_from) {
    clauses.push('w.regist_date >= ?')
    params.push(f.released_from)
    oldest = sql(oldestId('regist_date >= ?'), f.released_from)
    bounds.push(`{id} <= ${oldest.sql}`)
    boundParams.push(f.released_from)
  }
  if (f.released_to) {
    clauses.push("w.regist_date < date(?, '+1 day')")
    params.push(f.released_to)
    newest = sql(newestId("regist_date < date(?, '+1 day')"), f.released_to)
    bounds.push(`{id} >= ${newest.sql}`)
    boundParams.push(f.released_to)
  }

  // Exclusions alone leave out works from all of them
  const exclude = excluded.length > 0 ? any(excluded) : undefined
  const base = required.length > 0 ? all(required) : exclude && tagMatch(ALL_TOKEN)
  const priced = prices.length > 0
  const dated = bounds.length > 0
  const alone = priced !== dated && base === undefined
  return {
    match: base && exclude ? `(${base}) NOT ${exclude}` : base,
    conditions: { sql: all(clauses), params },
    narrow,
    ids: { sql: all(bounds), params: boundParams },
    ranges:
      others === 0 && ((priced && dated) || alone)
        ? {
            price: priced ? { sql: all(prices), params: priceParams } : undefined,
            span: dated
              ? {
                  sql: `${newest.sql} AS newest, ${oldest.sql} AS oldest`,
                  params: [...newest.params, ...oldest.params],
                }
              : sql(EVERY_WORK),
            smaller: priced && dated ? undefined : priced ? 'price' : 'date',
          }
        : undefined,
  }
}

const isEmptyPlan = (plan: Plan) => plan.match === undefined && !plan.conditions.sql

const WORK_COUNT = "(SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'works')"

/** Whether a plan reads `work_fts f` first, then only the works it finds, by `work.id`. */
const matchFirst = (plan: Plan) => plan.match !== undefined && !plan.narrow

/** The rows of `work_fts` that match a plan, within its date range: `{id}` is their rowid. */
const matching = (match: string, plan: Plan, rowid: string): Query => ({
  sql: `work_fts MATCH ?${plan.ids.sql ? ` AND ${plan.ids.sql.replaceAll('{id}', rowid)}` : ''}`,
  params: [match, ...plan.ids.params],
})

/**
 * Whether work `id` matches: a lookup in the index. A one-character term is a
 * prefix query (`"x" *`), which would cost a lookup of every pair it begins
 * for each work: its matches are read once instead, one row each. The unary
 * `+` keeps SQLite from reading the works by them, out of order.
 */
const hasMatch = (match: string, id: string) =>
  match.includes('" *')
    ? `+${id} IN (SELECT rowid FROM work_fts WHERE work_fts MATCH ?)`
    : `EXISTS (SELECT 1 FROM work_fts WHERE work_fts MATCH ? AND rowid = ${id})`

/** A price range and a release date range that `ranged` read (`Ranges`). */
interface Both {
  price: Query | undefined
  /** The works of the date range are those from `newest` to `oldest` by id. */
  newest: number
  oldest: number
  /** Which of the two has fewer works: the one that is alone, or what `ranged` found (`smallerOf`). */
  smaller: 'price' | 'date' | undefined
}

/** A plan as `narrowed` leaves it, with what it read to tell. */
interface Narrowed {
  plan: Plan
  /** How many works the conditions hold for, up to `caps.count + 1`, if they were counted. */
  held: number | undefined
  /**
   * The ids of the works of two ranges, newest first, which `plan` then reads
   * alone: every one of them, or the newest `listable(caps) + 1` of more.
   */
  works?: readonly number[]
  /** The two ranges, if more works may be in both than are listed. */
  both?: Both | undefined
}

/** How many works of two ranges are listed whole: what a count and the facets each take. */
const listable = (caps: SearchCaps) => Math.max(caps.count, caps.facets)

/**
 * `plan` with the works `ids` alone for its conditions, to read first. Works
 * that follow one another by id are a range of ids, a row read for each: a
 * list costs three, for `json_each`, for the b-tree of `IN` and for the work.
 */
const listed = (plan: Plan, ids: readonly number[]): Plan => {
  const first = Math.min(...ids)
  const last = Math.max(...ids)
  return {
    ...plan,
    conditions:
      ids.length > 0 && last - first + 1 === ids.length
        ? { sql: 'w.id >= ? AND w.id <= ?', params: [first, last] }
        : { sql: 'w.id IN (SELECT value FROM json_each(?))', params: [JSON.stringify(ids)] },
    narrow: true,
  }
}

/**
 * The `FROM` and `WHERE` of the works of a price range among those from id
 * `first` to `last`, which are read by id, in that order, through no index.
 */
const between = (price: Query | undefined, first: number, last: number): Query => ({
  sql: `FROM work w NOT INDEXED WHERE w.id >= ? AND w.id <= ?${price ? ` AND ${price.sql}` : ''}`,
  params: [first, last, ...(price?.params ?? [])],
})

/**
 * The `FROM` and `WHERE` of the works of the price range among those of the
 * date range, read through the price range's index instead: the unary `+`
 * keeps SQLite from reading them by id.
 */
const amongPriced = (price: Query, { newest, oldest }: Both): Query => ({
  sql: `FROM work w WHERE ${price.sql} AND +w.id >= ? AND +w.id <= ?`,
  params: [...price.params, newest, oldest],
})

/** The first `limit` works of a price range, read from its index alone. */
const priced = (price: Query, limit: number): Query => ({
  sql: `SELECT w.id FROM work w WHERE ${price.sql} LIMIT ?`,
  params: [...price.params, limit],
})

/**
 * Which of two ranges has fewer works. The date range has those between its
 * ends; the price range is counted by its index, no further than that.
 */
async function smallerOf(db: Db, { price, newest, oldest }: Both): Promise<'price' | 'date'> {
  if (!price) return 'date'
  const dated = oldest - newest + 1
  const from = priced(price, dated + 1)
  const counted = await db.all<{ n: number }>({
    sql: `SELECT count(*) AS n FROM (${from.sql})`,
    params: from.params,
  })
  return (counted[0]?.n ?? 0) <= dated ? 'price' : 'date'
}

/**
 * Finds the works of a price range and a release date range. One index
 * serves one of the two, and reading its works until enough are in the other
 * as well has no bound but that range: every work may be read to find none,
 * though the other range has few. So each range is read alone here, no
 * further than the other has works, and what is found is listed for the plan
 * to read by id: the search and its facets read neither range again.
 *
 * The price range is read from its index, which has the ids; the works of
 * the date range follow one another by id (`work.id` numbers them newest
 * first), and are read in that order until enough are found.
 *
 * 1. The price range, up to `caps.count` works: if it ends there, its works
 *    that the date range has too are all there are.
 * 2. The newest `caps.walk` works of the date range: where the works of both
 *    are common, enough of them are here.
 * 3. Else the range with fewer works (`smallerOf`), to its end if need be.
 *
 * Ahead of a match, only `caps.count` works are worth reading: with more in
 * each range, the match is read first, as with one common condition.
 *
 * One range alone is read the same way, as the range with fewer works: left
 * to choose, SQLite reads all of it and sorts, for a page or for the facets.
 * Without a price range there is no index to read first, and the works of the
 * date range are listed by id; without a date range, the works are all of
 * them, from the first id to the last.
 *
 * A price range alone has not been counted, which would read it whole, and
 * listing it whole sorts it: two rows read for each of its works. If they are
 * as common among the other works as among the newest `caps.walk`, twice as
 * many rows by id as it then has works cost no more: those are read before
 * (step 2 goes on), and find the works of a range that is not rare.
 */
async function ranged(
  db: Db,
  plan: Plan,
  { price, span, smaller: known }: Ranges,
  caps: SearchCaps,
): Promise<Narrowed> {
  const cap = caps.count
  const most = listable(caps)
  const listing = (works: readonly number[], both?: Both): Narrowed => ({
    plan: listed(plan, works),
    held: Math.min(works.length, cap + 1),
    works,
    both,
  })
  interface Ends {
    newest: number | null
    oldest: number | null
  }
  const ends = { sql: `SELECT ${span.sql}`, params: span.params }
  const [spans, few] = price
    ? await db.batch<[Ends, { id: number }]>([ends, priced(price, cap + 1)])
    : [await db.all<Ends>(ends), undefined]
  const newest = spans[0]?.newest ?? null
  const oldest = spans[0]?.oldest ?? null
  // `oldest` is before `newest` if no work is between the two ends of the date range
  if (newest === null || oldest === null || oldest < newest) return listing([])
  if (few && few.length <= cap) {
    const ids = few.map(row => row.id).filter(id => id >= newest && id <= oldest)
    return listing(ids.toSorted((a, b) => a - b))
  }
  const dated = oldest - newest + 1
  if (plan.match !== undefined && dated > cap) return { plan, held: undefined }

  const ids = async (from: Query, order: string, limit: number) => {
    const rows = await db.all<{ id: number }>({
      sql: `SELECT w.id ${from.sql} ORDER BY ${order} LIMIT ?`,
      params: [...from.params, limit],
    })
    return rows.map(row => row.id)
  }
  const both: Both = { price, newest, oldest, smaller: known }
  const window = plan.match === undefined ? Math.min(dated, caps.walk) : dated
  const head = await ids(between(price, newest, newest + window - 1), 'w.id', most + 1)
  if (head.length > most || window === dated) return listing(head, both)

  const smaller = known ?? (await smallerOf(db, both))
  const found = { ...both, smaller }
  const more = async (last: number) => [
    ...head,
    ...(await ids(between(price, newest + window, last), 'w.id', most + 1 - head.length)),
  ]
  if (smaller !== 'price' || !price) return listing(await more(oldest), found)
  if (known) {
    const expected = Math.ceil((head.length * dated) / window)
    const further = Math.min(dated, 2 * expected)
    if (further > window) {
      const works = await more(newest + further - 1)
      if (works.length > most || further === dated) return listing(works, found)
    }
  }
  return listing(await ids(amongPriced(price, both), '+w.id', most + 1), found)
}

/**
 * Counts the works that a plan's conditions hold for, up to `caps.count + 1`,
 * by their index; if there are no more than `caps.count`, the plan reads them
 * first. A price range and a release date range have an index each and are
 * read apart, as is one of them without a match (`ranged`). Returns the plan
 * and that count, unless there was nothing to count.
 */
async function narrowed(db: Db, plan: Plan, caps: SearchCaps): Promise<Narrowed> {
  if (!plan.conditions.sql || plan.narrow) return { plan, held: undefined }
  if (plan.ranges) return ranged(db, plan, plan.ranges, caps)
  const cap = caps.count
  const counted = await db.all<{ n: number }>({
    sql: `SELECT count(*) AS n FROM (SELECT 1 FROM work w WHERE ${plan.conditions.sql} LIMIT ?)`,
    params: [...plan.conditions.params, cap + 1],
  })
  const held = counted[0]?.n ?? 0
  return { plan: { ...plan, narrow: held <= cap }, held }
}

/**
 * How `filter` finds its works. `searchWorks` and `workFacets` each work this
 * out unless it is passed to them, as a page that calls both does: what
 * `narrowed` reads is then read once.
 */
export const planWorks = (db: Db, filter: WorkFilter, caps: SearchCaps = SEARCH_CAPS) =>
  narrowed(db, planFilter(filter), caps)

/**
 * The `FROM` and `WHERE` clauses of a plan. A narrow one reads its works
 * first and looks each up in the index.
 */
function source(plan: Plan): Query {
  const { conditions } = plan
  if (plan.match !== undefined && plan.narrow) {
    return {
      sql: `FROM work w WHERE ${conditions.sql} AND ${hasMatch(plan.match, 'w.id')}`,
      params: [...conditions.params, plan.match],
    }
  }
  if (plan.match !== undefined) {
    const match = matching(plan.match, plan, 'f.rowid')
    return {
      sql: `FROM work_fts f JOIN work w ON w.id = f.rowid WHERE ${match.sql}${
        conditions.sql ? ` AND ${conditions.sql}` : ''
      }`,
      params: [...match.params, ...conditions.params],
    }
  }
  return {
    sql: `FROM work w${conditions.sql ? ` WHERE ${conditions.sql}` : ''}`,
    params: conditions.params,
  }
}

/**
 * Counts up to `cap + 1` matches, from the index alone where it can: one row
 * read per match. Without a filter, the number of works is stored.
 */
function countQuery(plan: Plan, cap: number): Query {
  if (isEmptyPlan(plan)) return sql(`SELECT ${WORK_COUNT} AS n`)
  if (plan.match !== undefined && !plan.conditions.sql) {
    return sql(
      'SELECT count(*) AS n FROM (SELECT 1 FROM work_fts WHERE work_fts MATCH ? LIMIT ?)',
      plan.match,
      cap + 1,
    )
  }
  const from = source(plan)
  return {
    sql: `SELECT count(*) AS n FROM (SELECT 1 ${from.sql} LIMIT ?)`,
    params: [...from.params, cap + 1],
  }
}

/**
 * `work.id` numbers the works newest first and is the index's rowid, so a
 * match in either date order stops after the rows of the page. Without one,
 * the release date index gives the same order and also serves date ranges.
 * The few works of a narrow plan are sorted instead: the unary `+` keeps
 * SQLite from going through an order's index for them.
 */
function orderBy(sort: Sort, plan: Plan) {
  if (plan.narrow) return ORDER_BY[sort].replaceAll('w.', '+w.')
  if (matchFirst(plan) && sort === 'newest') return 'f.rowid'
  if (matchFirst(plan) && sort === 'oldest') return 'f.rowid DESC'
  return ORDER_BY[sort]
}

interface Page {
  limit: number
  offset: number
}

function pageQuery(plan: Plan, sort: Sort, { limit, offset }: Page): Query {
  const from = source(plan)
  return {
    sql: `SELECT ${SUMMARY_COLUMNS} ${from.sql} ORDER BY ${orderBy(sort, plan)} LIMIT ? OFFSET ?`,
    params: [...from.params, limit, offset],
  }
}

/**
 * The page of a match in another order, found by going through the first
 * `window` works of that order's index and looking each up in `work_fts`:
 * where the match is common, a few rows rather than every match and a sort.
 * A one-character term reads its matches once instead (`hasMatch`), but does
 * not sort them.
 *
 * The outer query has no `ORDER BY`, so that it stops at the end of the page:
 * it reads `t`, a co-routine, in the order of its index. `CROSS JOIN` keeps
 * `t` in the outer loop, where D1 would otherwise start from an index of a
 * condition, such as the release date; `tests/` checks every order.
 */
function walkQuery(
  match: string,
  plan: Plan,
  sort: Exclude<Sort, DateSort>,
  window: number,
  page: Page,
): Query {
  const { conditions } = plan
  return {
    sql: `SELECT ${SUMMARY_COLUMNS}
      FROM (SELECT w.id FROM work w ORDER BY ${ORDER_BY[sort]} LIMIT ?) t
      CROSS JOIN work w
      WHERE w.id = t.id AND ${hasMatch(match, 't.id')}${conditions.sql ? ` AND ${conditions.sql}` : ''}
      LIMIT ? OFFSET ?`,
    params: [window, match, ...conditions.params, page.limit, page.offset],
  }
}

/**
 * How far `reachQuery` goes for a page. `works` are the newest of both ranges,
 * as `ranged` listed them: if the others are as common in the rest of the date
 * range, sorting them all reads twice as many rows as there are, and
 * `wholeQuery` reads no fewer. The walk goes on as far as that, and no less
 * far than `caps.walk`: a fixed length gave up on a common range whose works
 * an order has few of at its start, and sorted tens of thousands.
 */
function reach(works: readonly number[], { newest, oldest }: Both, caps: SearchCaps) {
  const read = (works.at(-1) ?? oldest) - newest + 1
  const expected = Math.ceil((works.length * (oldest - newest + 1)) / read)
  return Math.max(caps.walk, 2 * expected)
}

/**
 * A page of two ranges that more works are in than `ranged` listed, in an
 * order other than newest first, found among the first `window` works of that
 * order: where the works of both are common, a few rows. Oldest first, these
 * are the last works of the date range by id. Another order goes through its
 * index, within the price range if it is by price.
 *
 * The works of the order are read as a co-routine, in the order of its index,
 * and the outer query has no `ORDER BY`: it stops at the end of the page. Each
 * work walked is one row to D1, its index entry and itself: looking the works
 * up in a join, as `walkQuery` does, reads a second row for each that the date
 * range has.
 */
function reachQuery(
  { price, newest, oldest }: Both,
  sort: Exclude<Sort, 'newest'>,
  window: number,
  { limit, offset }: Page,
): Query {
  if (sort === 'oldest') {
    const from = between(price, Math.max(newest, oldest - window + 1), oldest)
    return {
      sql: `SELECT ${SUMMARY_COLUMNS} ${from.sql} ORDER BY w.id DESC LIMIT ? OFFSET ?`,
      params: [...from.params, limit, offset],
    }
  }
  const walked = price && (sort === 'price_asc' || sort === 'price_desc') ? price : sql('')
  // A price range leaves out the works without a price; without one, they come last
  const order = price ? ORDER_BY[sort].replace(' NULLS LAST', '') : ORDER_BY[sort]
  return {
    sql: `SELECT ${SUMMARY_COLUMNS}
      FROM (SELECT ${SUMMARY_COLUMNS}, w.id FROM work w${walked.sql ? ` WHERE ${walked.sql}` : ''}
        ORDER BY ${order} LIMIT ?) w
      WHERE w.id >= ? AND w.id <= ?${price ? ` AND ${price.sql}` : ''}
      LIMIT ? OFFSET ?`,
    params: [...walked.params, window, newest, oldest, ...(price?.params ?? []), limit, offset],
  }
}

/**
 * The same page from every work of the range with fewer works, sorted: for
 * when the works of both ranges are too rare in the order for `reachQuery` to
 * find the page.
 */
function wholeQuery(
  both: Both,
  smaller: 'price' | 'date',
  sort: Sort,
  { limit, offset }: Page,
): Query {
  const from =
    smaller === 'price' && both.price
      ? amongPriced(both.price, both)
      : between(both.price, both.newest, both.oldest)
  return {
    sql: `SELECT ${SUMMARY_COLUMNS} ${from.sql}
      ORDER BY ${ORDER_BY[sort].replaceAll('w.', '+w.')} LIMIT ? OFFSET ?`,
    params: [...from.params, limit, offset],
  }
}

const toSummary = (row: WorkRow): WorkSummary => ({
  product_id: row.product_id,
  work_name: row.work_name,
  circle: row.circle,
  maker_id: row.maker_id,
  age_category: ageName(row.age_category),
  work_image: row.work_image,
  work_url: row.work_url,
  regist_date: row.regist_date,
  price: row.price,
  official_price: row.official_price,
  discount_rate: row.discount_rate,
  dl_count: row.dl_count,
  wishlist_count: row.wishlist_count,
  rate_average: row.rate_average,
  rate_count: row.rate_count,
  review_count: row.review_count,
  genres: parseList(row.genres),
  voice_actors: parseList(row.voice_actors),
})

/**
 * One page of the works that match `search`. Their count stops at
 * `caps.count`, and so do the pages. A match in an order other than by date
 * is counted first: where it is common, `walkQuery` finds the page.
 *
 * The works of a price range and a release date range, or of one of them
 * without a match, are listed by `ranged`, and a page is read from that list
 * by id. If more works are in both than it listed, an order other than newest
 * first looks for its page among the first works of that order (`reachQuery`,
 * as far as `reach`), then in every work of the range with fewer
 * (`wholeQuery`).
 */
export async function searchWorks(
  db: Db,
  search: WorkSearch,
  caps: SearchCaps = SEARCH_CAPS,
  planned: Promise<Narrowed> = planWorks(db, search, caps),
): Promise<WorkSearchResult> {
  const { plan, held, works, both } = await planned
  const { sort } = search
  const offset = (search.page - 1) * search.per_page
  const page = { limit: Math.min(search.per_page, caps.count - offset), offset }
  const counting = countQuery(plan, caps.count)

  let n: number
  let rows: WorkRow[] = []
  if (plan.match === undefined && held !== undefined) {
    // The conditions are the whole filter, and their count its count
    n = held
    const shown = page.limit > 0 && n > offset
    if (shown && works && both && works.length > listable(caps) && sort !== 'newest') {
      rows = await db.all<WorkRow>(reachQuery(both, sort, reach(works, both, caps), page))
      // As with a match, should a planner read the walk out of order
      if (sort !== 'oldest' && !inOrder(rows, sort)) rows = []
      if (rows.length < page.limit) {
        const smaller = both.smaller ?? (await smallerOf(db, both))
        rows = await db.all<WorkRow>(wholeQuery(both, smaller, sort, page))
      }
    } else if (shown && works && byDate(sort)) {
      // Listed works are newest first, so a page by date is a part of the list
      const ids = (sort === 'newest' ? works : works.toReversed()).slice(
        offset,
        offset + page.limit,
      )
      rows = await db.all<WorkRow>(
        pageQuery(listed(plan, ids), sort, { limit: ids.length, offset: 0 }),
      )
    } else if (shown) {
      rows = await db.all<WorkRow>(pageQuery(plan, sort, page))
    }
  } else if (page.limit <= 0) {
    n = (await db.all<{ n: number }>(counting))[0]?.n ?? 0
  } else if (plan.match !== undefined && matchFirst(plan) && !byDate(search.sort)) {
    n = (await db.all<{ n: number }>(counting))[0]?.n ?? 0
    const expected = Math.min(page.limit, n - offset)
    if (n > caps.count) {
      rows = await db.all<WorkRow>(walkQuery(plan.match, plan, search.sort, caps.walk, page))
      // Should a planner read the walk out of order, read every match instead
      if (!inOrder(rows, search.sort)) rows = []
    }
    if (expected > 0 && rows.length < expected) {
      rows = await db.all<WorkRow>(pageQuery(plan, search.sort, page))
    }
  } else {
    const [counted, found] = await db.batch<[{ n: number }, WorkRow]>([
      counting,
      pageQuery(plan, search.sort, page),
    ])
    n = counted[0]?.n ?? 0
    rows = found
  }

  const capped = !isEmptyPlan(plan) && n > caps.count
  const total = capped ? caps.count : n
  return {
    total,
    capped,
    page: search.page,
    per_page: search.per_page,
    pages: Math.ceil(Math.min(total, caps.count) / search.per_page),
    items: rows.map(toSummary),
  }
}

export async function getWork(db: Db, id: string): Promise<WorkDetail | null> {
  const [works, reviews] = await db.batch<[WorkDetailRow, Review]>([
    sql(
      `SELECT ${SUMMARY_COLUMNS}, w.site_id, w.series, w.description, w.file_size,
         w.file_size_bytes, w.stat_fetched_at, w.creators, w.file_formats, w.events,
         w.sample_images
       FROM work w WHERE w.product_id = ?`,
      id,
    ),
    sql('SELECT url, rating FROM review WHERE product_id = ? ORDER BY page_id DESC', id),
  ])
  const row = works[0]
  if (!row) return null
  const parsed: unknown = JSON.parse(row.creators)
  const creators = new Map<string, unknown>(
    typeof parsed === 'object' && parsed !== null ? Object.entries(parsed) : [],
  )
  const names = (role: CreatorRole) => stringList(creators.get(role))
  return {
    ...toSummary(row),
    site_id: row.site_id,
    series: row.series,
    description: row.description,
    file_size: row.file_size,
    file_size_bytes: row.file_size_bytes,
    file_formats: parseList(row.file_formats),
    events: parseList(row.events),
    creators: {
      voice_actor: names('voice_actor'),
      scenario: names('scenario'),
      illustration: names('illustration'),
      author: names('author'),
      music: names('music'),
    },
    sample_images: parseList(row.sample_images),
    reviews,
    stat_fetched_at: row.stat_fetched_at,
  }
}

interface ListOptions {
  q?: string | undefined
  limit: number
}

/** Case-insensitive substring match on `name`, most works first. */
async function listNames<T extends NameCount>(
  db: Db,
  table: string,
  columns: readonly (keyof T & string)[],
  where: Query,
  { q, limit }: ListOptions,
): Promise<{ total: number; items: T[] }> {
  const clauses = [where.sql, ...(q ? ['instr(lower(name), lower(?)) > 0'] : [])].filter(Boolean)
  const params = [...where.params, ...(q ? [q] : [])]
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const [counted, items] = await db.batch<[{ n: number }, T]>([
    { sql: `SELECT count(*) AS n FROM ${table} ${whereSql}`, params },
    {
      sql: `SELECT ${columns.join(', ')} FROM ${table} ${whereSql}
            ORDER BY count DESC, name LIMIT ?`,
      params: [...params, limit],
    },
  ])
  return { total: counted[0]?.n ?? 0, items }
}

export const listGenres = (db: Db, options: ListOptions) =>
  listNames<NameCount>(db, 'genre', ['name', 'count'], sql(''), options)

export const listCreators = (db: Db, role: string, options: ListOptions) =>
  listNames<NameCount>(db, 'creator', ['name', 'count'], sql('role = ?', role), options)

export const listCircles = (db: Db, options: ListOptions) =>
  listNames<Circle>(db, 'circle', ['name', 'maker_id', 'count'], sql(''), options)

const byCount = (a: NameCount, b: NameCount) =>
  b.count - a.count || (a.name < b.name ? -1 : Number(a.name > b.name))

/** The `limit` most common names, leaving out `chosen`. */
function tally(lists: Iterable<string[]>, chosen: readonly string[], limit: number): NameCount[] {
  const skip = new Set(chosen)
  const counts = new Map<string, number>()
  for (const list of lists) {
    for (const name of list) if (!skip.has(name)) counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return Array.from(counts, ([name, count]) => ({ name, count }))
    .toSorted(byCount)
    .slice(0, limit)
}

/** The `limit` circles with the most works, leaving out a chosen one. */
function tallyCircles(
  works: readonly { maker_id: string | null; circle: string | null }[],
  filter: WorkFilter,
  limit: number,
): Circle[] {
  const counts = new Map<string, Circle>()
  for (const { maker_id, circle } of works) {
    if (maker_id === null || maker_id === filter.maker_id) continue
    if (circle !== null && circle === filter.circle) continue
    const entry = counts.get(maker_id) ?? { name: circle ?? maker_id, maker_id, count: 0 }
    entry.count += 1
    counts.set(maker_id, entry)
  }
  return Array.from(counts.values()).toSorted(byCount).slice(0, limit)
}

/**
 * Genres, voice actors and circles among the works that match `filter`, most
 * common first. Values already in the filter are left out, so that every
 * entry narrows the result further.
 *
 * The tags of the newest `caps.facets` matches are counted here: `json_each`
 * and `GROUP BY` would read some twenty rows per match in D1, where this
 * reads two. Without a filter, the counts over every work are stored.
 *
 * The works of a price range and a release date range, or of one of them
 * without a match, are listed by `ranged`, and their tags read by id.
 */
export async function workFacets(
  db: Db,
  filter: WorkFilter,
  limit: number,
  caps: SearchCaps = SEARCH_CAPS,
  planned: Promise<Narrowed> = planWorks(db, filter, caps),
): Promise<Facets> {
  const { plan, works } = await planned
  if (isEmptyPlan(plan)) {
    const [counted, genres, actors, circles] = await db.batch<
      [{ n: number }, NameCount, NameCount, Circle]
    >([
      countQuery(plan, caps.count),
      sql('SELECT name, count FROM genre ORDER BY count DESC, name LIMIT ?', limit),
      sql(
        "SELECT name, count FROM creator WHERE role = 'voice_actor' ORDER BY count DESC, name LIMIT ?",
        limit,
      ),
      sql('SELECT name, maker_id, count FROM circle ORDER BY count DESC, name LIMIT ?', limit),
    ])
    return { works: counted[0]?.n ?? 0, sampled: false, genres, voice_actors: actors, circles }
  }

  // Listed works are newest first: without a match to look up, the first are all that is read,
  // by id, which is their order and needs no sort
  const first = works && plan.match === undefined
  const newest = first ? listed(plan, works.slice(0, caps.facets + 1)) : plan
  const from = source(newest)
  const found = await db.all<{
    genres: string
    voice_actors: string
    maker_id: string | null
    circle: string | null
  }>({
    sql: `SELECT w.genres, w.voice_actors, w.maker_id, w.circle ${from.sql}
      ORDER BY ${first ? 'w.id' : orderBy('newest', newest)} LIMIT ?`,
    params: [...from.params, caps.facets + 1],
  })
  const rows = found.slice(0, caps.facets)
  return {
    works: rows.length,
    sampled: found.length > caps.facets,
    genres: tally(
      rows.map(row => parseList(row.genres)),
      [...(filter.genre ?? []), ...(filter.exclude_genre ?? [])],
      limit,
    ),
    voice_actors: tally(
      rows.map(row => parseList(row.voice_actors)),
      filter.voice_actor ?? [],
      limit,
    ),
    circles: tallyCircles(rows, filter, limit),
  }
}

export async function getStats(db: Db): Promise<Stats> {
  const rows = await db.all<{ key: string; value: string | null }>(
    sql('SELECT key, value FROM meta'),
  )
  const meta = new Map(rows.map(row => [row.key, row.value]))
  const count = (key: string) => Number(meta.get(key) ?? 0)
  return {
    works: count('works'),
    genres: count('genres'),
    voice_actors: count('voice_actors'),
    circles: count('circles'),
    oldest_release: meta.get('oldest_release') ?? null,
    newest_release: meta.get('newest_release') ?? null,
    last_crawl_at: meta.get('last_crawl_at') ?? null,
    reviews: count('reviews'),
    reviewed_works: count('reviewed_works'),
    last_review_at: meta.get('last_review_at') ?? null,
  }
}
