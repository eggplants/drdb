import { describe, expect, test } from 'bun:test'
import { SEARCH_CAPS, SORTS, type SearchCaps, type Sort } from '../src/server/constants'
import type { Db, Param, Query } from '../src/server/db'
import { getStats, getWork, planWorks, searchWorks, workFacets } from '../src/server/repository'
import { WorkSearchQuery } from '../src/server/schemas'
import { createFixtureDb, type FixtureWork } from './fixture'

const db = createFixtureDb()

// Filters are checked newest first, unless a test names another order
const search = (query: Record<string, unknown> = {}) =>
  searchWorks(db, WorkSearchQuery.parse({ sort: 'newest', ...query }))
const ids = async (query: Record<string, unknown> = {}) =>
  (await search(query)).items.map(w => w.product_id)

describe('searchWorks', () => {
  test('returns every work, newest first, without filters', async () => {
    const result = await search()
    expect(result.total).toBe(4)
    expect(result.capped).toBe(false)
    expect(result.pages).toBe(1)
    expect(result.items.map(w => w.product_id)).toEqual([
      'RJ01000003',
      'RJ01000002',
      'RJ01000001',
      'RJ01000004',
    ])
  })

  test('sorts by wishlist count by default', async () => {
    const result = await searchWorks(db, WorkSearchQuery.parse({}))
    expect(result.items.map(w => w.product_id)).toEqual(await ids({ sort: 'wishlist' }))
    expect(result.items.map(w => w.product_id)).not.toEqual(await ids())
  })

  test('requires every genre by default', async () => {
    expect(await ids({ genre: 'ASMR' })).toEqual(['RJ01000003', 'RJ01000002', 'RJ01000001'])
    expect(await ids({ genre: ['ASMR', '癒し'] })).toEqual(['RJ01000002', 'RJ01000001'])
    expect(await ids({ genre: ['ASMR', '癒し', 'バイノーラル/ダミヘ'] })).toEqual(['RJ01000002'])
    expect(await ids({ genre: ['癒し', '朗読'] })).toEqual([])
  })

  test('ignores repeated genres when counting matches', async () => {
    expect(await ids({ genre: ['癒し', '癒し'] })).toEqual(['RJ01000002', 'RJ01000001'])
  })

  test('matches any genre in or mode', async () => {
    expect(await ids({ genre: ['耳かき', '朗読'], genre_mode: 'or' })).toEqual([
      'RJ01000001',
      'RJ01000004',
    ])
  })

  test('excludes genres', async () => {
    expect(await ids({ genre: 'ASMR', exclude_genre: 'バイノーラル/ダミヘ' })).toEqual([
      'RJ01000001',
    ])
  })

  test('excludes genres without requiring any', async () => {
    expect(await ids({ exclude_genre: 'ASMR' })).toEqual(['RJ01000004'])
    expect((await search({ exclude_genre: ['ASMR', '朗読'] })).total).toBe(0)
    const result = await search({ exclude_genre: 'バイノーラル/ダミヘ', circle: 'サークルA' })
    expect(result.total).toBe(1)
    expect(result.items.map(w => w.product_id)).toEqual(['RJ01000001'])
  })

  test('combines index and column filters', async () => {
    const result = await search({ q: '声優', max_price: 600 })
    expect(result.total).toBe(2)
    expect(result.items.map(w => w.product_id)).toEqual(['RJ01000001', 'RJ01000004'])
    expect(await ids({ genre: 'ASMR', age: 'r18' })).toEqual(['RJ01000003', 'RJ01000002'])
    expect(
      await ids({ genre: ['耳かき', '朗読'], genre_mode: 'or', exclude_genre: '朗読' }),
    ).toEqual(['RJ01000001'])
    expect(await ids({ q: 'rj01000002 癒し' })).toEqual(['RJ01000002'])
    expect(await ids({ q: 'rj01000002 朗読' })).toEqual([])
  })

  test('sorts matches oldest first', async () => {
    expect(await ids({ q: '声優', sort: 'oldest' })).toEqual([
      'RJ01000004',
      'RJ01000001',
      'RJ01000002',
      'RJ01000003',
    ])
  })

  test('requires every voice actor', async () => {
    expect(await ids({ voice_actor: '声優A' })).toEqual(['RJ01000002', 'RJ01000001'])
    expect(await ids({ voice_actor: ['声優A', '声優B'] })).toEqual(['RJ01000002'])
  })

  test('matches keywords in titles, descriptions and creator names', async () => {
    expect(await ids({ q: '耳かき' })).toEqual(['RJ01000003', 'RJ01000001'])
    expect(await ids({ q: '耳かき 添い寝' })).toEqual(['RJ01000001'])
    expect(await ids({ q: '声優C' })).toEqual(['RJ01000004'])
    expect(await ids({ q: 'rj01000004' })).toEqual(['RJ01000004'])
  })

  test('folds width and case in keywords', async () => {
    expect(await ids({ q: '１００％' })).toEqual(['RJ01000002'])
    expect(await ids({ q: 'ｒｊ01000004' })).toEqual(['RJ01000004'])
  })

  test('treats LIKE wildcards in keywords literally', async () => {
    expect(await ids({ q: '100%_' })).toEqual(['RJ01000002'])
    expect(await ids({ q: '0%' })).toEqual(['RJ01000002'])
    expect(await ids({ q: '%_' })).toEqual(['RJ01000002'])
  })

  test('filters by age, circle, price and release date', async () => {
    expect(await ids({ age: 'general' })).toEqual(['RJ01000001'])
    expect(await ids({ age: ['general', 'r15'] })).toEqual(['RJ01000001', 'RJ01000004'])
    expect(await ids({ circle: 'サークルA' })).toEqual(['RJ01000002', 'RJ01000001'])
    expect(await ids({ maker_id: 'RG00002' })).toEqual(['RJ01000003'])
    expect(await ids({ min_price: 500, max_price: 1100 })).toEqual(['RJ01000002', 'RJ01000001'])
    expect(await ids({ released_from: '2026-01-10', released_to: '2026-02-10' })).toEqual([
      'RJ01000002',
      'RJ01000001',
    ])
  })

  test('bounds a match by release date', async () => {
    const dates = [undefined, '2025-01-01', '2025-12-24', '2026-01-10', '2026-02-11', '2027-01-01']
    const cases = [{ q: '声優' }, { genre: 'ASMR' }, { exclude_genre: '耳かき' }].flatMap(query =>
      dates.flatMap(from => dates.map(to => ({ query, from, to }))),
    )
    await Promise.all(
      cases.map(async ({ query, from, to }) => {
        const every = (await search({ ...query, per_page: 100 })).items
        const expected = every
          .filter(w => !from || (w.regist_date ?? '') >= from)
          .filter(w => !to || (w.regist_date ?? '') < `${to}~`)
          .map(w => w.product_id)
        const range = { ...query, released_from: from, released_to: to }
        expect(await ids(range)).toEqual(expected)
        expect(await ids({ ...range, sort: 'oldest' })).toEqual(expected.toReversed())
      }),
    )
  })

  test('sorts with missing values last', async () => {
    expect(await ids({ sort: 'downloads' })).toEqual([
      'RJ01000001',
      'RJ01000002',
      'RJ01000004',
      'RJ01000003',
    ])
    expect(await ids({ sort: 'rating' })).toEqual([
      'RJ01000001',
      'RJ01000003',
      'RJ01000004',
      'RJ01000002',
    ])
    expect((await ids({ sort: 'price_asc' }))[0]).toBe('RJ01000004')
  })

  test('paginates', async () => {
    const first = await search({ per_page: 3 })
    const second = await search({ per_page: 3, page: 2 })
    expect(first.pages).toBe(2)
    expect(first.items).toHaveLength(3)
    expect(second.items.map(w => w.product_id)).toEqual(['RJ01000004'])
    expect((await search({ per_page: 3, page: 3 })).items).toEqual([])
  })

  test('counts keyword matches on every page, past the last one too', async () => {
    // Every work credits a voice actor named 声優…
    expect((await search({ q: '声優', per_page: 1 })).total).toBe(4)
    expect((await search({ q: '声優', per_page: 1, page: 4 })).items).toHaveLength(1)
    const past = await search({ q: '声優', per_page: 1, page: 6 })
    expect(past.total).toBe(4)
    expect(past.items).toEqual([])
  })

  test('hydrates summaries', async () => {
    const [work] = (await search({ q: 'RJ01000002' })).items
    expect(work).toMatchObject({
      product_id: 'RJ01000002',
      circle: 'サークルA',
      age_category: 'r18',
      work_image:
        'https://img.dlsite.jp/modpub/images2/work/doujin/RJ01001000/RJ01000002_img_main.jpg',
      genres: ['ASMR', 'バイノーラル/ダミヘ', '癒し'],
      voice_actors: ['声優A', '声優B'],
    })
  })
})

describe('getWork', () => {
  test('returns details', async () => {
    const work = await getWork(db, 'RJ01000001')
    expect(work).toMatchObject({
      product_id: 'RJ01000001',
      series: null,
      file_formats: ['WAV'],
      events: ['コミックマーケット105'],
      sample_images: ['https://img.dlsite.jp/smp1.jpg', 'https://img.dlsite.jp/smp2.jpg'],
    })
    expect(work?.creators.voice_actor).toEqual(['声優A'])
    expect(work?.creators.scenario).toEqual(['シナリオ担当'])
  })

  test('returns null for an unknown ID', async () => {
    expect(await getWork(db, 'RJ99999999')).toBeNull()
  })
})

describe('workFacets', () => {
  test('counts genres among matching works, leaving out chosen ones', async () => {
    const facets = await workFacets(db, WorkSearchQuery.parse({ genre: '癒し' }), 10)
    expect(facets.works).toBe(2)
    expect(facets.sampled).toBe(false)
    expect(facets.genres).toEqual([
      { name: 'ASMR', count: 2 },
      { name: 'バイノーラル/ダミヘ', count: 1 },
      { name: '耳かき', count: 1 },
    ])
    expect(facets.voice_actors).toEqual([
      { name: '声優A', count: 2 },
      { name: '声優B', count: 1 },
    ])
    expect(facets.circles).toEqual([{ name: 'サークルA', maker_id: 'RG00001', count: 2 }])
  })

  test('leaves the chosen circle out', async () => {
    const [byName, byMaker] = await Promise.all([
      workFacets(db, WorkSearchQuery.parse({ circle: 'サークルA' }), 10),
      workFacets(db, WorkSearchQuery.parse({ maker_id: 'RG00001' }), 10),
    ])
    expect(byName.works).toBe(2)
    expect(byName.circles).toEqual([])
    expect(byMaker.circles).toEqual([])
  })

  test('counts among works left after an exclusion', async () => {
    const facets = await workFacets(db, WorkSearchQuery.parse({ exclude_genre: 'ASMR' }), 10)
    expect(facets).toEqual({
      works: 1,
      sampled: false,
      genres: [{ name: '朗読', count: 1 }],
      voice_actors: [{ name: '声優C', count: 1 }],
      circles: [{ name: 'サークルC', maker_id: 'RG00003', count: 1 }],
    })
  })

  test('falls back to the global lists without filters', async () => {
    const facets = await workFacets(db, WorkSearchQuery.parse({}), 2)
    expect(facets.works).toBe(4)
    expect(facets.genres).toEqual([
      { name: 'ASMR', count: 3 },
      { name: 'バイノーラル/ダミヘ', count: 2 },
    ])
    expect(facets.circles).toEqual([
      { name: 'サークルA', maker_id: 'RG00001', count: 2 },
      { name: 'サークルB', maker_id: 'RG00002', count: 1 },
    ])
  })
})

test('getStats', async () => {
  expect(await getStats(db)).toEqual({
    works: 4,
    genres: 5,
    voice_actors: 3,
    circles: 3,
    oldest_release: '2025-12-24 00:00:00',
    newest_release: '2026-03-01 00:00:00',
    last_crawl_at: '2026-12-02 13:09:14+00:00',
    reviews: 3,
    reviewed_works: 3,
    last_review_at: '2026-03-01 09:00:00',
  })
})

/** Whether a search made a query with `text`. */
const read = (trips: Query[][], text: string) => trips.flat().some(q => q.sql.includes(text))

describe('caps', () => {
  const caps: SearchCaps = { count: 2, facets: 2, walk: 100 }

  /**
   * A search under `caps`, with its queries, one list per round trip. With
   * `reorder`, the rows of a walk come back reversed.
   */
  async function capped(
    query: Record<string, unknown>,
    { limits = caps, reorder = false, unchecked = {} } = {},
  ) {
    const trips: Query[][] = []
    const recorded: Db = {
      all: async <T>(q: Query) => {
        trips.push([q])
        const rows = await db.all<T>(q)
        return reorder && q.sql.includes('CROSS JOIN') ? rows.toReversed() : rows
      },
      batch: async queries => {
        trips.push(queries)
        return db.batch(queries)
      },
    }
    const parsed = { ...WorkSearchQuery.parse(query), ...unchecked }
    const result = await searchWorks(recorded, parsed, limits)
    return { ...result, trips }
  }

  test('count up to the cap and page no further', async () => {
    const [first, past, few, none] = await Promise.all([
      capped({ genre: 'ASMR', per_page: 1 }),
      capped({ genre: 'ASMR', per_page: 1, page: 3 }),
      capped({ genre: '癒し', per_page: 1 }),
      // Without a filter, the number of works is stored
      capped({ per_page: 1 }),
    ])
    expect(first).toMatchObject({ total: 2, capped: true, pages: 2 })
    expect(past.items).toEqual([])
    expect(few.capped).toBe(false)
    expect(none).toMatchObject({ total: 4, capped: false, pages: 2 })
  })

  test('find a common match in another order through that order', async () => {
    const queries = [
      { genre: 'ASMR' },
      { exclude_genre: '朗読' },
      { q: '声優' },
      // Conditions with an index of their own
      { q: '声優', released_from: '2026-01-01', max_price: 2200 },
    ]
    const sorts = ['downloads', 'rating', 'price_asc', 'price_desc', 'wishlist']
    await Promise.all(
      queries.flatMap(query =>
        sorts.map(async sort => {
          const all = await ids({ ...query, sort })
          const pages = await Promise.all(
            [1, 2].map(page => capped({ ...query, sort, page, per_page: 1 })),
          )
          // The last query was the walk, which found the page
          for (const page of pages) expect(page.trips.at(-1)?.[0]?.sql).toContain('CROSS JOIN')
          expect(pages.flatMap(page => page.items).map(w => w.product_id)).toEqual(all.slice(0, 2))
        }),
      ),
    )
  })

  test('read every match when the walk comes out of order', async () => {
    const { items, trips } = await capped({ genre: 'ASMR', sort: 'downloads' }, { reorder: true })
    expect(items.map(w => w.product_id)).toEqual(['RJ01000001', 'RJ01000002'])
    expect(trips).toHaveLength(3)
  })

  test('read every match when the walk comes up short', async () => {
    const limits = { ...caps, walk: 1 }
    const page = await capped(
      { genre: 'ASMR', sort: 'downloads', page: 2, per_page: 1 },
      { limits },
    )
    expect(page.items.map(w => w.product_id)).toEqual(['RJ01000002'])
    expect(page.trips).toHaveLength(3)
  })

  test('walk only for many matches, and look a one-character term up once', async () => {
    // Few matches are read in full
    expect(read((await capped({ genre: '癒し', sort: 'downloads' })).trips, 'EXISTS')).toBe(false)
    // The schema refuses such a term, but the search still finds its works
    expect(WorkSearchQuery.safeParse({ q: '優' }).success).toBe(false)
    const oneChar = await capped({ sort: 'downloads' }, { unchecked: { q: '優' } })
    expect(oneChar.items.map(w => w.product_id)).toEqual(['RJ01000001', 'RJ01000002'])
    expect(oneChar.trips).toHaveLength(2)
    expect(read(oneChar.trips, 'EXISTS')).toBe(false)
  })

  test('read the works of few conditions first', async () => {
    // Two works cost 1,000 yen or more, three were released in 2026
    const few = { min_price: 1000 }
    const many = { released_from: '2026-01-01' }
    await Promise.all(
      [few, { ...few, genre: 'ASMR' }, { ...few, exclude_genre: '朗読' }].map(async query => {
        const [all, page] = await Promise.all([
          ids({ ...query, sort: 'downloads' }),
          capped({ ...query, sort: 'downloads' }),
        ])
        expect(page.items.map(w => w.product_id)).toEqual(all)
        expect(read(page.trips, '+w.dl_count')).toBe(true)
      }),
    )
    const { trips } = await capped({ ...many, genre: 'ASMR', sort: 'downloads' })
    expect(read(trips, '+w.dl_count')).toBe(false)
    expect(read(trips, 'CROSS JOIN')).toBe(true)
    const facets = await workFacets(db, WorkSearchQuery.parse({ ...few, q: '声優' }), 10, caps)
    expect(facets).toMatchObject({ works: 2, sampled: false })
  })

  test('read the works of a circle or product ID first', async () => {
    const byCircle = await capped({ circle: 'サークルA', genre: '癒し', sort: 'downloads' })
    expect(byCircle.items.map(w => w.product_id)).toEqual(['RJ01000001', 'RJ01000002'])
    expect(read(byCircle.trips, 'JOIN work w')).toBe(false)
    expect(await ids({ maker_id: 'RG00001', exclude_genre: '耳かき' })).toEqual(['RJ01000002'])
    expect(await ids({ q: 'RJ01000003 耳かき' })).toEqual(['RJ01000003'])
    expect(await ids({ q: 'RJ01000003 朗読' })).toEqual([])
  })

  test('tally the facets of the newest matches', async () => {
    expect(await workFacets(db, WorkSearchQuery.parse({ genre: 'ASMR' }), 10, caps)).toEqual({
      works: 2,
      sampled: true,
      genres: [
        { name: 'バイノーラル/ダミヘ', count: 2 },
        { name: '癒し', count: 1 },
      ],
      voice_actors: [
        { name: '声優B', count: 2 },
        { name: '声優A', count: 1 },
      ],
      circles: [
        { name: 'サークルA', maker_id: 'RG00001', count: 1 },
        { name: 'サークルB', maker_id: 'RG00002', count: 1 },
      ],
    })
  })
})

const reviewsOf = async (id: string) => (await getWork(db, id))?.reviews

describe('reviews', () => {
  test('attach each article to the work it is titled after, or its first link', async () => {
    expect(await reviewsOf('RJ01000001')).toEqual([
      { url: 'https://doonroom.blog.jp/archives/101.html', rating: 9 },
    ])
    expect(await reviewsOf('RJ01000002')).toEqual([
      { url: 'https://doonroom.blog.jp/archives/103.html', rating: 7 },
    ])
    expect(await reviewsOf('RJ01000003')).toEqual([
      { url: 'https://doonroom.blog.jp/archives/102.html', rating: null },
    ])
    expect(await reviewsOf('RJ01000004')).toEqual([])
  })

  test('filter works with a review', async () => {
    expect(await ids({ reviewed: 'on' })).toEqual(['RJ01000003', 'RJ01000002', 'RJ01000001'])
    expect(await ids({ reviewed: 'true', genre: '癒し' })).toEqual(['RJ01000002', 'RJ01000001'])
    expect(await ids({ reviewed: 'false' })).toHaveLength(4)
  })

  test('filter works by the score of their articles', async () => {
    expect(await ids({ min_review_rating: '8' })).toEqual(['RJ01000001'])
    expect(await ids({ max_review_rating: '7' })).toEqual(['RJ01000002'])
    expect(await ids({ min_review_rating: '7', max_review_rating: '9' })).toEqual([
      'RJ01000002',
      'RJ01000001',
    ])
    expect(await ids({ min_review_rating: '9', genre: '癒し' })).toEqual(['RJ01000001'])
    expect(await ids({ min_review_rating: '10' })).toEqual([])
    // 0 is a score, and an article without one matches no range
    expect(await ids({ min_review_rating: '0', max_review_rating: '10' })).toEqual([
      'RJ01000002',
      'RJ01000001',
    ])
    // As with prices, a range with nothing in it finds nothing
    expect(await ids({ min_review_rating: '9', max_review_rating: '7' })).toEqual([])
    expect(await ids({ min_review_rating: '9', max_review_rating: '7', q: 'サークルA' })).toEqual(
      [],
    )
  })

  test('find works by the text, tags and plays of their articles', async () => {
    expect(await ids({ review_q: 'カウントダウン' })).toEqual(['RJ01000001'])
    expect(await ids({ review_q: 'ささやき' })).toEqual(['RJ01000003'])
    expect(await ids({ review_q: '添い寝 眠る' })).toEqual(['RJ01000001'])
    expect(await ids({ review_q: '添い寝 話す' })).toEqual([])
    // Keywords stay apart from the articles
    expect(await ids({ q: 'カウントダウン' })).toEqual([])
  })

  test('are optional', async () => {
    const plain = createFixtureDb(undefined, { reviews: false })
    expect((await getWork(plain, 'RJ01000001'))?.reviews).toEqual([])
    expect((await getStats(plain)).reviews).toBe(0)
    expect((await searchWorks(plain, WorkSearchQuery.parse({ reviewed: 'on' }))).total).toBe(0)
  })
})

/** The date `n` days after 2025-01-01. */
const day = (n: number) => new Date(Date.UTC(2025, 0, 1 + n)).toISOString().slice(0, 10)

describe('a price range and a release date range', () => {
  // Sixty works, one a day from 2025-01-01, with prices, downloads and ratings in other orders
  const N = 60
  const works: FixtureWork[] = Array.from({ length: N }, (_, i) => ({
    id: `RJ02${String(i).padStart(6, '0')}`,
    name: `作品${i}`,
    circle: `サークル${i % 7}`,
    maker: `RG1000${i % 7}`,
    age: 1,
    date: `${day((i * 23) % N)} 00:00:00`,
    price: ((i * 37) % N) * 100,
    dl: (i * 17) % N,
    rate: i % 5 === 0 ? null : 1 + ((i * 7) % 40) / 10,
    genres: i % 2 === 0 ? ['ASMR', `タグ${i % 3}`] : [`タグ${i % 3}`],
    actors: [`声優${i % 4}`],
  }))
  const many = createFixtureDb(works, { reviews: false })
  const tight: SearchCaps = { count: 5, facets: 5, walk: 10 }

  interface Filter {
    min_price?: number | undefined
    max_price?: number | undefined
    released_from?: string | undefined
    released_to?: string | undefined
    genre?: string
  }
  const PRICES: [number | undefined, number | undefined][] = [
    [0, 5900],
    [0, 400],
    [0, 1400],
    [1000, 3900],
    [3000, undefined],
    [undefined, 2900],
    [2500, 2500],
    [6000, 7000],
  ]
  const DATES: [string | undefined, string | undefined][] = [
    ['2025-01-01', '2025-03-01'],
    ['2025-01-10', '2025-01-13'],
    ['2025-01-10', '2025-02-20'],
    ['2025-01-05', '2025-01-20'],
    [undefined, '2025-01-31'],
    ['2025-02-10', undefined],
    ['2099-01-01', '2099-12-31'],
    ['2025-02-01', '2025-01-01'],
  ]
  const FILTERS: Filter[] = PRICES.flatMap(([min_price, max_price]) =>
    DATES.map(([released_from, released_to]) => ({
      min_price,
      max_price,
      released_from,
      released_to,
    })),
  )

  const ORDERS: Record<Sort, string> = {
    newest: 'regist_date DESC, product_id DESC',
    oldest: 'regist_date ASC, product_id ASC',
    downloads: 'dl_count DESC, product_id DESC',
    rating: 'rate_average DESC, rate_count DESC, product_id DESC',
    reviews: 'review_count DESC, product_id DESC',
    wishlist: 'wishlist_count DESC, product_id DESC',
    price_asc: 'price ASC NULLS LAST, product_id ASC',
    price_desc: 'price DESC, product_id DESC',
  }

  /** The works of a filter in an order, found by reading every work and sorting them. */
  async function truth(filter: Filter, sort: Sort = 'newest', from = many) {
    const parts: [string, Param | undefined][] = [
      ['+price >= ?', filter.min_price],
      ['+price <= ?', filter.max_price],
      ['+regist_date >= ?', filter.released_from],
      ["+regist_date < date(?, '+1 day')", filter.released_to],
      ['instr(genres, ?) > 0', filter.genre === undefined ? undefined : `"${filter.genre}"`],
    ]
    const given = parts.filter((part): part is [string, Param] => part[1] !== undefined)
    const rows = await from.all<{ product_id: string }>({
      sql: `SELECT product_id FROM work NOT INDEXED
        WHERE ${['1', ...given.map(([text]) => text)].join(' AND ')} ORDER BY ${ORDERS[sort]}`,
      params: given.map(([, value]) => value),
    })
    return rows.map(row => row.product_id)
  }

  /** How many works each of the two ranges of a filter has: every work, where it has no such range. */
  async function sizes({ min_price, max_price, released_from, released_to }: Filter, from = many) {
    const [priced, dated] = await Promise.all([
      truth({ min_price, max_price }, 'newest', from),
      truth({ released_from, released_to }, 'newest', from),
    ])
    return { priced: priced.length, dated: dated.length }
  }

  /** The genres of works, counted, without those of the filter. */
  function tagged(productIds: readonly string[], filter: Filter, among = works) {
    const counts = new Map<string, number>()
    const genres = productIds.flatMap(id => among.find(w => w.id === id)?.genres ?? [])
    for (const name of genres) {
      if (name !== filter.genre) counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return Array.from(counts, ([name, count]) => `${name}:${count}`).toSorted()
  }

  interface Read extends Query {
    plan: string[]
  }

  /**
   * A page of a search, then its facets, under `caps`: with every query made
   * and, unless `plans` is off, how SQLite reads it.
   */
  async function view(
    query: Record<string, unknown>,
    caps: SearchCaps = tight,
    plans = true,
    from = many,
  ) {
    const reads: Read[] = []
    const keep = async (made: Query) => {
      const plan = plans
        ? await from.all<{ detail: string }>({
            sql: `EXPLAIN QUERY PLAN ${made.sql}`,
            params: made.params,
          })
        : []
      reads.push({ ...made, plan: plan.map(row => row.detail) })
    }
    const recorded: Db = {
      all: async <T>(made: Query) => {
        await keep(made)
        return from.all<T>(made)
      },
      batch: async queries => {
        const list: Query[] = queries
        await Promise.all(list.map(keep))
        return from.batch(queries)
      },
    }
    const parsed = WorkSearchQuery.parse(query)
    const planned = planWorks(recorded, parsed, caps)
    const result = await searchWorks(recorded, parsed, caps, planned)
    const searched = reads.length
    const facets = await workFacets(recorded, parsed, 50, caps, planned)
    return { result, facets, reads, searched, found: result.items.map(w => w.product_id) }
  }

  /** What a query reads, by a part of its text. */
  const KINDS: [string, string][] = [
    ['AS newest', 'ends'],
    ['json_each', 'listed'],
    ['FROM work w WHERE w.id >= ?', 'listed'],
    ['LIMIT ?) w', 'walk'],
    ['NOT INDEXED', 'by date'],
    ['+w.id >= ?', 'by price'],
    ['SELECT count', 'count'],
    ['', 'priced'],
  ]
  const kind = (made: Query) => KINDS.find(([text]) => made.sql.includes(text))?.[1]

  const BY_ID = 'SEARCH w USING INTEGER PRIMARY KEY (rowid=?)'
  const BY_IDS = 'SEARCH w USING INTEGER PRIMARY KEY (rowid>? AND rowid<?)'
  const SORTED = 'USE TEMP B-TREE FOR ORDER BY'
  const PRICE_INDEX = 'SEARCH w USING COVERING INDEX work_price_idx'
  const PRICE_RANGE = 'SEARCH w USING INDEX work_price_idx (price>? AND price<?)'
  /** How the page of an order is found among its first works: through its index, each with its row. */
  const WALKED: Record<Exclude<Sort, 'newest' | 'oldest'>, string> = {
    downloads: 'SCAN w USING INDEX work_dl_count_idx',
    rating: 'SCAN w USING INDEX work_rating_idx',
    reviews: 'SCAN w USING INDEX work_review_count_idx',
    wishlist: 'SCAN w USING INDEX work_wishlist_count_idx',
    price_asc: 'SCAN w USING INDEX work_price_idx',
    price_desc: 'SCAN w USING INDEX work_price_idx',
  }
  /** How the page of each order is read, of many works of a price range or of a date range alone. */
  const throughAlone = (priced: boolean): Record<Sort, string> => ({
    ...WALKED,
    newest: BY_IDS,
    oldest: BY_IDS,
    // A price range leaves out the works without a price, and is walked alone
    ...(priced ? { price_asc: PRICE_RANGE, price_desc: PRICE_RANGE } : {}),
  })

  /**
   * Checks every query of a search of two ranges, without a match: how it
   * reads `work`, by its plan, and how far, by its parameters. One range
   * `alone` is the other for every work.
   */
  function expectBounded(
    reads: readonly Read[],
    { priced, dated }: { priced: number; dated: number },
    caps: SearchCaps,
    alone = false,
  ) {
    const most = Math.max(caps.count, caps.facets)
    let byDate = 0
    for (const made of reads) {
      const { sql, params, plan } = made
      const limit = Number(params.at(-1))
      // No query reads every work, nor one range for the works of the other: a walk reads its
      // co-routine, which stops with it
      if (kind(made) !== 'walk') expect(plan).not.toContain('SCAN w')
      expect(sql).not.toMatch(/w\.regist_date (>=|<) /)
      switch (kind(made)) {
        case 'ends': {
          // An entry of the date index for each end of the range, or the first and the last work
          const searches = plan.filter(line => line.startsWith('SEARCH'))
          expect(searches).toHaveLength(2)
          for (const line of searches) {
            if (sql.includes('min(id)')) expect(line).toBe('SEARCH work')
            else expect(line).toStartWith('SEARCH work USING COVERING INDEX work_regist_date_idx')
          }
          break
        }
        case 'listed': {
          // The works that were found, by id: a range of ids if they follow one another
          const range = !sql.includes('json_each')
          expect(plan).toContain(range ? BY_IDS : BY_ID)
          expect(
            range
              ? Number(params[1]) - Number(params[0]) + 1
              : JSON.parse(String(params[0])).length,
          ).toBeLessThanOrEqual(most + 1)
          break
        }
        case 'walk': {
          // The first works of an order, through its index: `caps.walk` of them, or as many as
          // sorting the works expected in both would read, which are no more than the date range has
          const walked = sql.slice(0, sql.indexOf('LIMIT ?) w')).split('?').length - 1
          expect(Number(params[walked])).toBeGreaterThanOrEqual(caps.walk)
          expect(Number(params[walked])).toBeLessThanOrEqual(Math.max(caps.walk, 2 * dated))
          expect(plan).toContain('CO-ROUTINE w')
          expect(plan).not.toContain(SORTED)
          expect(plan.filter(line => /^(SCAN|SEARCH) w USING INDEX/.test(line))).toHaveLength(1)
          break
        }
        case 'by date': {
          // Works of the date range, by id and through no index
          const width = Number(params[1]) - Number(params[0]) + 1
          expect(plan).toContain(BY_IDS)
          expect(plan.join().includes('_idx')).toBe(false)
          expect(width).toBeLessThanOrEqual(dated)
          if (sql.startsWith('SELECT w.id')) byDate += width
          // All of them, sorted, if they are the fewer; else the last of them
          else if (plan.includes(SORTED)) expect(dated).toBeLessThanOrEqual(priced)
          break
        }
        case 'by price': {
          // Every work of the price range, if they are the fewer
          expect(plan[0]).toMatch(/^SEARCH w USING (COVERING )?INDEX work_price_idx/)
          expect(priced).toBeLessThanOrEqual(dated)
          break
        }
        default: {
          // Entries of the price index: as many as `caps.count`, or as the date range has works
          expect(sql).toMatch(/SELECT w\.id FROM work w WHERE w\.price [<>]= \?[^)]* LIMIT \?\)?$/)
          expect(plan.some(line => line.startsWith(PRICE_INDEX))).toBe(true)
          expect(limit).toBeLessThanOrEqual(Math.max(caps.count, dated) + 1)
        }
      }
    }
    // The date range is read once at most, and past its newest works only if it has the fewer:
    // a price range alone, which is not counted, is looked for further among them first
    expect(byDate).toBeLessThanOrEqual(dated)
    if (byDate > caps.walk && !alone) expect(dated).toBeLessThan(priced)
  }

  /**
   * Checks the pages 1 and 3 of each filter, two works a page, in every order
   * and under each of `limits`, and their facets, against `truth`.
   */
  async function expectTruth(
    filters: readonly Filter[],
    limits: readonly SearchCaps[],
    from = many,
    among = works,
  ) {
    const searches = filters.flatMap(filter =>
      limits.flatMap(caps =>
        SORTS.flatMap(sort => [1, 3].map(page => ({ filter, caps, sort, page }))),
      ),
    )
    await Promise.all(
      searches.map(async ({ filter, caps, sort, page }) => {
        const [all, newest, { result, facets, found }] = await Promise.all([
          truth(filter, sort, from),
          truth(filter, 'newest', from),
          view({ ...filter, sort, page, per_page: 2 }, caps, false, from),
        ])
        const offset = (page - 1) * 2
        const shown = newest.slice(0, caps.facets)
        expect({ filter, caps, sort, page, found }).toEqual({
          filter,
          caps,
          sort,
          page,
          found: all.slice(offset, Math.min(offset + 2, caps.count)),
        })
        expect(result).toMatchObject({
          total: Math.min(all.length, caps.count),
          capped: all.length > caps.count,
        })
        expect(facets).toMatchObject({ works: shown.length, sampled: all.length > caps.facets })
        expect(facets.genres.map(g => `${g.name}:${g.count}`).toSorted()).toEqual(
          tagged(shown, filter, among),
        )
      }),
    )
  }

  test('find the works that reading every work finds', async () => {
    await expectTruth(
      FILTERS.flatMap(ranges => [ranges, { ...ranges, genre: 'ASMR' }]),
      [tight, SEARCH_CAPS],
    )
  })

  test('read each range no further than the other has works', async () => {
    await Promise.all(
      FILTERS.flatMap(filter =>
        SORTS.flatMap(sort =>
          [1, 3].map(async page => {
            const [counts, { reads }] = await Promise.all([
              sizes(filter),
              view({ ...filter, sort, page, per_page: 2 }),
            ])
            expectBounded(reads, counts, tight)
          }),
        ),
      ),
    )
  })

  test('read a few rows where the two share no work', async () => {
    // Every price in a year without works, and every date at a price without: one
    // range was read to its end for the works of the other, which has none
    const apart: Filter[] = [
      {
        min_price: 0,
        max_price: 1_000_000,
        released_from: '2099-01-01',
        released_to: '2099-12-31',
      },
      {
        min_price: 1_000_000,
        max_price: 1_000_000,
        released_from: '1900-01-01',
        released_to: '2099-12-31',
      },
    ]
    await Promise.all(
      apart
        .flatMap(filter => [filter, { ...filter, genre: 'ASMR' }])
        .map(async filter => {
          const { result, facets, reads } = await view({ ...filter })
          expect(result).toMatchObject({ total: 0, capped: false, items: [] })
          expect(facets).toMatchObject({ works: 0, sampled: false })
          // The ends of the date range and the first works of the price range, then no work
          expect(reads.map(kind)).toEqual([
            'ends',
            'priced',
            ...(filter.genre ? ['listed', 'listed'] : []),
            'listed',
          ])
          expect(reads[1]?.params.at(-1)).toBe(tight.count + 1)
          expect(reads[1]?.plan[0]).toStartWith(PRICE_INDEX)
          for (const made of reads.slice(2)) expect(made.params[0]).toBe('[]')
        }),
    )
  })

  test('find a page of many works of both through its order', async () => {
    // Every price, and 51 days: sorting these read the price range to its end
    const wide = {
      min_price: 0,
      max_price: 1_000_000,
      released_from: '2025-01-06',
      released_to: '2025-02-25',
    }
    // The other way around: half of the prices, and every date
    const long = {
      min_price: 3000,
      max_price: 5900,
      released_from: '1900-01-01',
      released_to: '2099-12-31',
    }
    // Newest first, the page is a part of the list: a range of ids, or ids
    const through: Record<Sort, string> = {
      ...WALKED,
      newest: 'SEARCH w USING INTEGER PRIMARY KEY (rowid',
      oldest: BY_IDS,
      price_asc: PRICE_RANGE,
      price_desc: PRICE_RANGE,
    }
    await Promise.all(
      [wide, long].flatMap(filter =>
        SORTS.map(async sort => {
          const [all, { result, facets, found, reads, searched }] = await Promise.all([
            truth(filter, sort),
            view({ ...filter, sort, per_page: 2 }),
          ])
          expect(found).toEqual(all.slice(0, 2))
          expect(result).toMatchObject({ total: 5, capped: true })
          expect(facets).toMatchObject({ works: 5, sampled: true })
          // The page is the last query of the search, and the facets one more, by id
          const page = reads[searched - 1]
          expect(page?.plan.some(line => line.startsWith(through[sort]))).toBe(true)
          if (sort !== 'newest') expect(page?.plan).not.toContain(SORTED)
          expect(reads.slice(searched).map(kind)).toEqual(['listed'])
        }),
      ),
    )
  })

  test('sort the works of the range with fewer when the walk comes up short', async () => {
    // Seven days at every price, and seven prices on every day: too few to be among the
    // fourteen works of an order that sorting them would read
    const days = {
      min_price: 0,
      max_price: 5900,
      released_from: '2025-01-01',
      released_to: '2025-01-07',
    }
    const prices = {
      min_price: 1800,
      max_price: 2400,
      released_from: '2025-01-01',
      released_to: '2025-03-01',
    }
    const [byDate, byPrice] = await Promise.all(
      [days, prices].map(async filter => {
        const [all, { found, reads, searched }] = await Promise.all([
          truth(filter, 'downloads'),
          view({ ...filter, sort: 'downloads', page: 2, per_page: 2 }),
        ])
        expect(found).toEqual(all.slice(2, 4))
        return reads.slice(0, searched)
      }),
    )
    expect(byDate?.map(kind).slice(-3)).toEqual(['walk', 'count', 'by date'])
    expect(byDate?.at(-1)?.plan).toEqual([BY_IDS, SORTED])
    // The walk is twice the seven works long, and the count stops after them
    expect(byDate?.at(-3)?.params[0]).toBe(14)
    expect(byDate?.at(-2)?.params.at(-1)).toBe(8)
    // The price range was counted to list it: the ten newest works have none of its prices
    expect(byPrice?.map(kind).slice(-4)).toEqual(['count', 'by price', 'walk', 'by price'])
    expect(byPrice?.at(-1)?.plan).toEqual([PRICE_RANGE, SORTED])
  })

  test('count few works of both in the range with fewer, once', async () => {
    // Fifteen prices in 42 days, then 30 prices in sixteen days and in twelve
    const cheap = {
      min_price: 0,
      max_price: 1400,
      released_from: '2025-01-10',
      released_to: '2025-02-20',
    }
    const brief = { ...cheap, min_price: 1000, max_price: 3900, released_from: '2025-01-05' }
    const early: Filter = { max_price: 2900, released_to: '2025-01-12' }
    const [inPrices, inDays, inFirstDays] = await Promise.all(
      [cheap, { ...brief, released_to: '2025-01-20' }, early].map(async filter => {
        const [all, { result, facets, reads }] = await Promise.all([
          truth(filter, 'downloads'),
          view({ ...filter, sort: 'downloads', per_page: 2 }),
        ])
        expect(result).toMatchObject({ total: all.length, capped: false })
        expect(result.items.map(w => w.product_id)).toEqual(all.slice(0, 2))
        // The same facets as a search of its own finds
        expect(facets).toEqual(await workFacets(many, WorkSearchQuery.parse(filter), 50, tight))
        return {
          total: all.length,
          reads: reads.map(kind),
          limits: reads.map(r => r.params.at(-1)),
        }
      }),
    )
    // The newest ten days have too few: the price range is counted as far as the date range goes
    expect(inPrices).toMatchObject({
      total: 5,
      reads: ['ends', 'priced', 'by date', 'count', 'by price', 'listed', 'listed'],
    })
    expect(inPrices?.limits[3]).toBe(43)
    // It has more works than these days, which are read to the last
    expect(inDays).toMatchObject({
      total: 0,
      reads: ['ends', 'priced', 'by date', 'count', 'by date', 'listed'],
    })
    expect(inDays?.limits[3]).toBe(17)
    expect(inFirstDays).toMatchObject({
      total: 1,
      reads: ['ends', 'priced', 'by date', 'count', 'by date', 'listed', 'listed'],
    })
  })

  describe('each alone', () => {
    // The same works, and six more without a release date, a price or either
    const lacking: FixtureWork[] = Array.from({ length: 6 }, (_, i) => ({
      id: `RJ03${String(i).padStart(6, '0')}`,
      name: `欠け${i}`,
      circle: `サークル${i}`,
      maker: `RG2000${i}`,
      age: 1,
      date: i % 3 === 1 ? `${day(i * 9)} 00:00:00` : '',
      price: i % 3 === 0 ? i * 900 : null,
      dl: 55 - i * 10,
      rate: null,
      genres: i % 2 === 0 ? ['ASMR'] : ['タグ1'],
      actors: [`声優${i % 4}`],
    }))
    const odd = [...works, ...lacking]
    const mixed = createFixtureDb(odd, { reviews: false })
    const ALONE: Filter[] = [
      ...PRICES.map(([min_price, max_price]) => ({ min_price, max_price })),
      ...DATES.map(([released_from, released_to]) => ({ released_from, released_to })),
    ]
    const EVERY_PRICE = { min_price: 0, max_price: 1_000_000 }
    const EVERY_DATE = { released_from: '1900-01-01', released_to: '2099-12-31' }
    test('finds the works that reading every work finds', async () => {
      // Under the last, the walk reaches fewer works than are listed: the rest of the range is read
      await expectTruth(ALONE, [tight, { count: 8, facets: 8, walk: 4 }, SEARCH_CAPS], mixed, odd)
    })

    test('is read as the one with fewer works, which is not counted', async () => {
      await Promise.all(
        ALONE.flatMap(filter =>
          SORTS.flatMap(sort =>
            [1, 3].map(async page => {
              const [counts, { reads }] = await Promise.all([
                sizes(filter, mixed),
                view({ ...filter, sort, page, per_page: 2 }, tight, true, mixed),
              ])
              expectBounded(reads, counts, tight, true)
              expect(reads.map(kind)).not.toContain('count')
            }),
          ),
        ),
      )
    })

    test('finds a page of many works through its order', async () => {
      // Every price, then every date: sorting these read every work, twice, for the page and the facets
      await Promise.all(
        [EVERY_PRICE, EVERY_DATE].flatMap(filter =>
          SORTS.map(async sort => {
            const priced = filter === EVERY_PRICE
            const [all, { result, facets, found, reads, searched }] = await Promise.all([
              truth(filter, sort, mixed),
              view({ ...filter, sort, per_page: 2 }, tight, true, mixed),
            ])
            expect(found).toEqual(all.slice(0, 2))
            expect(result).toMatchObject({ total: 5, capped: true })
            expect(facets).toMatchObject({ works: 5, sampled: true })
            // The ends, the first prices of a price range and the newest works; then the page
            expect(reads.slice(0, searched - 1).map(kind)).toEqual(
              priced ? ['ends', 'priced', 'by date'] : ['ends', 'by date'],
            )
            const page = reads[searched - 1]
            expect(page?.plan).toContain(throughAlone(priced)[sort])
            if (sort !== 'newest') expect(page?.plan).not.toContain(SORTED)
            // And the facets, by id: the newest works follow one another, and are not sorted
            expect(reads.slice(searched).map(kind)).toEqual(['listed'])
            expect(reads.at(-1)?.plan).toEqual([BY_IDS])
          }),
        ),
      )
    })

    /** The queries of the second page by downloads, two works a page, which is checked. */
    async function secondPage(filter: Filter) {
      const [all, { found, reads, searched }] = await Promise.all([
        truth(filter, 'downloads'),
        view({ ...filter, sort: 'downloads', page: 2, per_page: 2 }),
      ])
      expect(found).toEqual(all.slice(2, 4))
      return reads.slice(0, searched)
    }

    test('walks an order as far as sorting the works would read', async () => {
      // Twelve days, whose fourth work by downloads is the 22nd of all, and eleven prices, whose
      // fourth is the 19th: past the ten works of `caps.walk`
      const [byDate, byPrice] = await Promise.all([
        secondPage({ released_from: '2025-01-01', released_to: '2025-01-12' }),
        secondPage({ min_price: 0, max_price: 1000 }),
      ])
      expect(byDate?.map(kind)).toEqual(['ends', 'by date', 'walk'])
      expect(byDate?.at(-1)?.params[0]).toBe(24)
      // The six newest works all have these prices: were the others the same, sixty works
      expect(byPrice?.map(kind)).toEqual(['ends', 'priced', 'by date', 'walk'])
      expect(byPrice?.at(-1)?.params[0]).toBe(120)
    })

    test('is sorted whole when the walk comes up short', async () => {
      // Seven days, and seven prices: too few to be among the works of an order that sorting
      // them would read
      const [byDate, byPrice] = await Promise.all([
        secondPage({ released_from: '2025-01-01', released_to: '2025-01-07' }),
        secondPage({ min_price: 1800, max_price: 2400 }),
      ])
      expect(byDate?.map(kind)).toEqual(['ends', 'by date', 'walk', 'by date'])
      expect(byDate?.at(-2)?.params[0]).toBe(14)
      expect(byDate?.at(-1)?.plan).toEqual([BY_IDS, SORTED])
      expect(byPrice?.map(kind)).toEqual([
        'ends',
        'priced',
        'by date',
        'by price',
        'walk',
        'by price',
      ])
      expect(byPrice?.at(-1)?.plan).toEqual([PRICE_RANGE, SORTED])
    })

    test('looks further by id for a price range before reading it whole', async () => {
      // Of the ten newest works, five, one and none have these prices
      const [common, rare, none] = await Promise.all(
        [
          { min_price: 0, max_price: 500 },
          { min_price: 1000, max_price: 1500 },
          { min_price: 1100, max_price: 1600 },
        ].map(async filter => {
          const [all, { found, reads }] = await Promise.all([
            truth(filter),
            view({ ...filter, sort: 'newest', per_page: 2 }),
          ])
          expect(found).toEqual(all.slice(0, 2))
          return reads
            .filter(made => kind(made) === 'by date' || kind(made) === 'by price')
            .map(made => [kind(made), made.params[0], made.params[1]])
        }),
      )
      // Five in ten: thirty of the sixty, if the other works have them as often. Sorting those
      // reads sixty rows, as many as every work by id, which finds the sixth
      expect(common).toEqual([
        ['by date', 1, 10],
        ['by date', 11, 60],
      ])
      // One in ten: six of the sixty, and twelve rows by id, which do not have six of them
      expect(rare).toEqual([
        ['by date', 1, 10],
        ['by date', 11, 12],
        ['by price', 1000, 1500],
      ])
      expect(none).toEqual([
        ['by date', 1, 10],
        ['by price', 1100, 1600],
      ])
    })
  })
})
