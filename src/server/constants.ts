/** `work.age_category` codes in the dojinvoice_db snapshot. */
export const AGE_CATEGORIES = ['general', 'r15', 'r18'] as const
export type AgeCategory = (typeof AGE_CATEGORIES)[number]

export const AGE_CODES: Record<AgeCategory, number> = { general: 1, r15: 2, r18: 3 }

export const AGE_LABELS: Record<AgeCategory, string> = {
  general: '全年齢',
  r15: 'R-15',
  r18: 'R-18',
}

/** `work_creator.role` values. */
export const CREATOR_ROLES = ['voice_actor', 'scenario', 'illustration', 'author', 'music'] as const
export type CreatorRole = (typeof CREATOR_ROLES)[number]

export const CREATOR_LABELS: Record<CreatorRole, string> = {
  voice_actor: '声優',
  scenario: 'シナリオ',
  illustration: 'イラスト',
  author: '作者',
  music: '音楽',
}

export const SORTS = [
  'wishlist',
  'newest',
  'oldest',
  'downloads',
  'rating',
  'reviews',
  'price_asc',
  'price_desc',
] as const
export type Sort = (typeof SORTS)[number]

export const DEFAULT_SORT: Sort = 'wishlist'

export const SORT_LABELS: Record<Sort, string> = {
  wishlist: 'お気に入り数順',
  newest: '新しい順',
  oldest: '古い順',
  downloads: 'DL 数順',
  rating: '評価順',
  reviews: 'レビュー数順',
  price_asc: '価格の安い順',
  price_desc: '価格の高い順',
}

export const GENRE_MODES = ['and', 'or'] as const

/** The scores of the review articles on 同人音声の部屋, out of 10. */
export const REVIEW_RATING = { min: 0, max: 10 } as const

/** Upper bounds on one request, which keep the rows D1 reads in check. */
export const LIMITS = {
  query: 100,
  terms: 5,
  genres: 10,
  excludeGenres: 10,
  voiceActors: 5,
  perPage: 100,
  page: 1000,
  facets: 100,
  list: 500,
} as const

/**
 * How far one search reads (`repository.ts`). It counts its matches up to
 * `count` and pages through no more than that; facets tally the newest
 * `facets` matches. A sort other than by date looks through the first `walk`
 * works of its order for the page before it reads every match instead.
 */
export const SEARCH_CAPS = { count: 1000, facets: 1000, walk: 5000 } as const
export type SearchCaps = { readonly [K in keyof typeof SEARCH_CAPS]: number }

/**
 * How many searches one client may run in `period` seconds, counted in each
 * data center (`search-limit.ts`). A Workers rate limiter counts over 10 or
 * 60 seconds only.
 */
export const SEARCH_RATE = { limit: 30, period: 60 } as const

/** drdb's DLsite affiliate ID, in the links to works (`src/lib/dlsite.ts`). */
export const DLSITE_AFFILIATE_ID = 'dvdb'
