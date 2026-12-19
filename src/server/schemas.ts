import { z } from '@hono/zod-openapi'
import {
  AGE_CATEGORIES,
  CREATOR_ROLES,
  DEFAULT_SORT,
  GENRE_MODES,
  LIMITS,
  REVIEW_RATING,
  SEARCH_CAPS,
  SORTS,
} from './constants'
import { MIN_TERM_LENGTH, hasShortTerm } from './search-index'

/** Treats a blank form field (`?q=`) as absent. */
const blankToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value

/**
 * Hono passes a query key that appears once as a string and one that repeats
 * as an array, so `?genre=a` must become `["a"]` before `z.array` sees it.
 * Blank and duplicate values are dropped.
 */
const toList = (value: unknown) => {
  if (value === undefined || value === null) return undefined
  const values = (Array.isArray(value) ? value : [value])
    .map(v => (typeof v === 'string' ? v.trim() : v))
    .filter(v => v !== '')
  return values.length > 0 ? [...new Set(values)] : undefined
}

const listParam = <T extends z.ZodType>(
  name: string,
  item: T,
  max: number,
  items: { type: 'string'; enum?: readonly string[] },
  description: string,
  example?: string[],
) =>
  z.preprocess(toList, z.array(item).max(max).optional()).openapi({
    param: { name, in: 'query', style: 'form', explode: true },
    type: 'array',
    items: { ...items, enum: items.enum ? [...items.enum] : undefined },
    description,
    example,
  })

const textParam = (name: string, max: number, description: string, example?: string) =>
  z.preprocess(blankToUndefined, z.string().trim().max(max).optional()).openapi({
    param: { name, in: 'query' },
    type: 'string',
    description,
    example,
  })

/**
 * Space-separated search terms, each of `MIN_TERM_LENGTH` characters or more:
 * a shorter one would read every work it begins (`search-index.ts`).
 */
const keywordParam = (name: string, description: string, example: string) =>
  z
    .preprocess(
      blankToUndefined,
      z
        .string()
        .trim()
        .max(LIMITS.query)
        .refine(value => !hasShortTerm(value), `${MIN_TERM_LENGTH} 文字以上の語にしてください`)
        .optional(),
    )
    .openapi({
      param: { name, in: 'query' },
      type: 'string',
      description: `${description} Each term needs ${MIN_TERM_LENGTH} characters or more.`,
      example,
    })

const intParam = (name: string, min: number, max: number, description: string) =>
  z.preprocess(blankToUndefined, z.coerce.number().int().min(min).max(max).optional()).openapi({
    param: { name, in: 'query' },
    type: 'integer',
    minimum: min,
    maximum: max,
    description,
  })

const dateParam = (name: string, description: string) =>
  z
    .preprocess(
      blankToUndefined,
      z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD')
        .optional(),
    )
    .openapi({
      param: { name, in: 'query' },
      type: 'string',
      format: 'date',
      description,
    })

/** A checkbox (`on`) or `true`/`1`; anything else, or nothing, is off. */
const flagParam = (name: string, description: string) =>
  z
    .preprocess(
      value => (typeof value === 'string' ? ['on', 'true', '1'].includes(value) : value),
      z.boolean().optional(),
    )
    .openapi({ param: { name, in: 'query' }, type: 'boolean', description })

const enumParam = <const T extends readonly [string, ...string[]]>(
  name: string,
  values: T,
  fallback: T[number],
  description: string,
) =>
  z.preprocess(blankToUndefined, z.enum(values).default(fallback)).openapi({
    param: { name, in: 'query' },
    type: 'string',
    enum: [...values],
    default: fallback,
    description,
  })

const WorkFilterQuery = z.object({
  q: keywordParam(
    'q',
    'Keyword. Space-separated terms must all match the title, circle, series, description or a creator name. A product ID (RJ…) matches that work.',
    '耳かき',
  ),
  genre: listParam(
    'genre',
    z.string().max(100),
    LIMITS.genres,
    { type: 'string' },
    `Genre tag to require. Repeat the parameter for several tags (up to ${LIMITS.genres}).`,
    ['ASMR', '癒し'],
  ),
  genre_mode: enumParam(
    'genre_mode',
    GENRE_MODES,
    'and',
    '`and`: works with every `genre`. `or`: works with any of them.',
  ),
  exclude_genre: listParam(
    'exclude_genre',
    z.string().max(100),
    LIMITS.excludeGenres,
    { type: 'string' },
    `Genre tag to exclude. Repeat for several tags (up to ${LIMITS.excludeGenres}).`,
  ),
  voice_actor: listParam(
    'voice_actor',
    z.string().max(100),
    LIMITS.voiceActors,
    { type: 'string' },
    `Voice actor to require (exact name). Repeat to require all of them (up to ${LIMITS.voiceActors}).`,
  ),
  circle: textParam('circle', 200, 'Circle name (exact match).'),
  maker_id: textParam('maker_id', 20, 'Maker ID (exact match), e.g. RG01077172.'),
  age: listParam(
    'age',
    z.enum(AGE_CATEGORIES),
    AGE_CATEGORIES.length,
    { type: 'string', enum: AGE_CATEGORIES },
    'Age categories to include. Repeat for several. Omit for all.',
  ),
  min_price: intParam('min_price', 0, 1_000_000, 'Minimum current price (JPY, tax included).'),
  max_price: intParam('max_price', 0, 1_000_000, 'Maximum current price (JPY, tax included).'),
  released_from: dateParam('released_from', 'Released on or after this date.'),
  released_to: dateParam('released_to', 'Released on or before this date.'),
  reviewed: flagParam(
    'reviewed',
    'Only works with a review article on 同人音声の部屋 (doonroom.blog.jp).',
  ),
  review_q: keywordParam(
    'review_q',
    'Keyword in the review articles on 同人音声の部屋: their title, tags, plays and text, which the API does not return. Space-separated terms must all match.',
    'カウントダウン',
  ),
  min_review_rating: intParam(
    'min_review_rating',
    REVIEW_RATING.min,
    REVIEW_RATING.max,
    'Only works with a review article on 同人音声の部屋 scored this or higher, out of 10. A work with several articles matches if any of them is in range; an article without a score never does.',
  ),
  max_review_rating: intParam(
    'max_review_rating',
    REVIEW_RATING.min,
    REVIEW_RATING.max,
    'Only works with a review article on 同人音声の部屋 scored this or lower, out of 10.',
  ),
})
export type WorkFilter = z.infer<typeof WorkFilterQuery>

export const WorkSearchQuery = WorkFilterQuery.extend({
  sort: enumParam('sort', SORTS, DEFAULT_SORT, 'Sort order.'),
  page: z
    .preprocess(blankToUndefined, z.coerce.number().int().min(1).max(LIMITS.page).default(1))
    .openapi({
      param: { name: 'page', in: 'query' },
      type: 'integer',
      minimum: 1,
      maximum: LIMITS.page,
      default: 1,
    }),
  per_page: z
    .preprocess(blankToUndefined, z.coerce.number().int().min(1).max(LIMITS.perPage).default(20))
    .openapi({
      param: { name: 'per_page', in: 'query' },
      type: 'integer',
      minimum: 1,
      maximum: LIMITS.perPage,
      default: 20,
    }),
})
export type WorkSearch = z.infer<typeof WorkSearchQuery>

export const FacetQuery = WorkFilterQuery.extend({
  limit: z
    .preprocess(blankToUndefined, z.coerce.number().int().min(1).max(LIMITS.facets).default(30))
    .openapi({
      param: { name: 'limit', in: 'query' },
      type: 'integer',
      minimum: 1,
      maximum: LIMITS.facets,
      default: 30,
      description: 'Entries per facet.',
    }),
})

export const ListQuery = z.object({
  q: textParam('q', LIMITS.query, 'Substring to filter names by (case-insensitive).'),
  limit: z
    .preprocess(blankToUndefined, z.coerce.number().int().min(1).max(LIMITS.list).default(50))
    .openapi({
      param: { name: 'limit', in: 'query' },
      type: 'integer',
      minimum: 1,
      maximum: LIMITS.list,
      default: 50,
    }),
})

export const CreatorListQuery = ListQuery.extend({
  role: enumParam('role', CREATOR_ROLES, 'voice_actor', 'Creator role.'),
})

export const WorkIdParam = z.object({
  id: z
    .string()
    .regex(/^[A-Z]{2}\d+$/, 'expected a product ID such as RJ01693731')
    .openapi({ param: { name: 'id', in: 'path' }, example: 'RJ01693731' }),
})

const WorkSummarySchema = z
  .object({
    product_id: z.string().openapi({ example: 'RJ01693731' }),
    work_name: z.string(),
    circle: z.string().nullable(),
    maker_id: z.string().nullable(),
    age_category: z.enum(AGE_CATEGORIES).nullable(),
    work_image: z.url().nullable().openapi({ description: 'Main image (https).' }),
    work_url: z.url().openapi({ description: 'Work page on DLsite.' }),
    regist_date: z
      .string()
      .nullable()
      .openapi({ description: 'Release date and time (JST), `YYYY-MM-DD HH:MM:SS`.' }),
    price: z.int().nullable().openapi({ description: 'Current price (JPY, tax included).' }),
    official_price: z.int().nullable(),
    discount_rate: z.int().nullable(),
    dl_count: z.int().nullable(),
    wishlist_count: z.int().nullable(),
    rate_average: z.number().nullable(),
    rate_count: z.int().nullable(),
    review_count: z.int().nullable(),
    genres: z.array(z.string()),
    voice_actors: z.array(z.string()),
  })
  .openapi('WorkSummary')
export type WorkSummary = z.infer<typeof WorkSummarySchema>

const ReviewSchema = z
  .object({
    url: z.url().openapi({ description: 'The article.' }),
    rating: z
      .int()
      .min(0)
      .max(10)
      .nullable()
      .openapi({ description: "The blog's score out of 10, or null if it gave none." }),
  })
  .openapi('Review')
export type Review = z.infer<typeof ReviewSchema>

export const WorkDetailSchema = WorkSummarySchema.extend({
  site_id: z.string().nullable(),
  series: z.string().nullable(),
  description: z.string().nullable(),
  file_size: z.string().nullable(),
  file_size_bytes: z.int().nullable(),
  file_formats: z.array(z.string()),
  events: z.array(z.string()),
  creators: z
    .object({
      voice_actor: z.array(z.string()),
      scenario: z.array(z.string()),
      illustration: z.array(z.string()),
      author: z.array(z.string()),
      music: z.array(z.string()),
    } satisfies Record<(typeof CREATOR_ROLES)[number], z.ZodType>)
    .openapi({ description: 'Credited names by role.' }),
  sample_images: z.array(z.url()),
  reviews: z.array(ReviewSchema).openapi({
    description:
      'Review articles on 同人音声の部屋 (doonroom.blog.jp), newest first: their link and score only.',
  }),
  stat_fetched_at: z
    .string()
    .nullable()
    .openapi({ description: 'When price and counts were fetched.' }),
}).openapi('WorkDetail')
export type WorkDetail = z.infer<typeof WorkDetailSchema>

export const WorkSearchResultSchema = z
  .object({
    total: z.int().openapi({
      description: `Works that match, counted up to ${SEARCH_CAPS.count} (see \`capped\`).`,
    }),
    capped: z.boolean().openapi({
      description: `More than \`total\` works match: a search counts ${SEARCH_CAPS.count} at most.`,
    }),
    page: z.int(),
    per_page: z.int(),
    pages: z.int().openapi({
      description: `Pages there are to read; they reach the first ${SEARCH_CAPS.count} works only.`,
    }),
    items: z.array(WorkSummarySchema),
  })
  .openapi('WorkSearchResult')
export type WorkSearchResult = z.infer<typeof WorkSearchResultSchema>

const NameCountSchema = z.object({ name: z.string(), count: z.int() }).openapi('NameCount')
export type NameCount = z.infer<typeof NameCountSchema>

export const NameCountListSchema = z
  .object({ total: z.int(), items: z.array(NameCountSchema) })
  .openapi('NameCountList')

const CircleSchema = z
  .object({ name: z.string(), maker_id: z.string(), count: z.int() })
  .openapi('Circle')
export type Circle = z.infer<typeof CircleSchema>

export const CircleListSchema = z
  .object({ total: z.int(), items: z.array(CircleSchema) })
  .openapi('CircleList')

export const FacetsSchema = z
  .object({
    works: z
      .int()
      .openapi({ description: 'Works whose tags, voice actors and circles were counted.' }),
    sampled: z.boolean().openapi({
      description: `More works match the filter: the counts cover the newest ${SEARCH_CAPS.facets} of them.`,
    }),
    genres: z.array(NameCountSchema),
    voice_actors: z.array(NameCountSchema),
    circles: z.array(CircleSchema).openapi({
      description: 'Circles by maker ID. A circle without a known name is named by its maker ID.',
    }),
  })
  .openapi('Facets')
export type Facets = z.infer<typeof FacetsSchema>

export const StatsSchema = z
  .object({
    works: z.int(),
    genres: z.int(),
    voice_actors: z.int(),
    circles: z.int(),
    oldest_release: z.string().nullable(),
    newest_release: z.string().nullable(),
    last_crawl_at: z.string().nullable().openapi({ description: 'When the snapshot was crawled.' }),
    reviews: z
      .int()
      .openapi({ description: 'Review articles of 同人音声の部屋 linked to a work.' }),
    reviewed_works: z.int(),
    last_review_at: z.string().nullable(),
  })
  .openapi('Stats')
export type Stats = z.infer<typeof StatsSchema>

export const ErrorSchema = z
  .object({
    error: z.string(),
    issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  })
  .openapi('Error')
