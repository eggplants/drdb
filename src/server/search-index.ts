/**
 * The tokens of `work_fts`, drdb's full-text index, made here for both the
 * build and the queries: D1 offers no tokenizer that finds Japanese words.
 *
 * `keywords` holds every two adjacent characters of a work's searchable text,
 * plus the last character of each whitespace-separated run. A term then
 * matches as the phrase of its own pairs, or, if it is one character long, as
 * a prefix: exactly where `normalizeText(text).includes(term)` would, at the
 * cost of one row read per matching work rather than one per work. A prefix
 * reads every work it begins, so searches refuse such terms
 * (`hasShortTerm`).
 *
 * `reviews` holds the text of a work's review articles on 同人音声の部屋 the
 * same way. It is searched, never served.
 *
 * `tags` holds one token per genre, voice actor and age category, one for
 * works with a review article, one per score of their articles and one every
 * work has, so that those filters and exclusions alone read the index too.
 */

/** Folds width and case so that `ＡＳＭＲ` finds `asmr`. */
export const normalizeText = (text: string) => text.normalize('NFKC').toLowerCase()

/** FTS5's `ascii` tokenizer splits only on ASCII punctuation and whitespace. */
export const FTS_OPTIONS = "content='', columnsize=0, tokenize='ascii'"

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/g
/** Full-width forms sit 0xFEE0 above their ASCII characters. */
const FULL_WIDTH_OFFSET = 0xfee0

/**
 * The runs of characters a term can match within, as code points, their ASCII
 * punctuation in full width so that the tokenizer keeps it.
 */
const runs = (text: string) =>
  normalizeText(text)
    .replaceAll(ASCII_PUNCTUATION, c => String.fromCodePoint(c.charCodeAt(0) + FULL_WIDTH_OFFSET))
    .split(/[\s\p{Cc}]+/u)
    .filter(run => run.length > 0)
    .map(run => Array.from(run))

const pairs = (chars: string[]) => chars.slice(1).map((c, i) => `${chars[i] ?? ''}${c}`)

/** A text column of a work (`keywords`, `reviews`): overlapping pairs of characters. */
export function keywordTokens(text: string) {
  const tokens: string[] = []
  for (const chars of runs(text)) tokens.push(...pairs(chars), chars.at(-1) ?? '')
  return tokens.join(' ')
}

/** The FTS5 query for one term, which holds no whitespace, in a text column. */
const textMatch = (column: 'keywords' | 'reviews', term: string) =>
  runs(term)
    .map(chars =>
      chars.length === 1
        ? `${column} : "${chars[0] ?? ''}" *`
        : `${column} : "${pairs(chars).join(' ')}"`,
    )
    .join(' AND ')

/** The fewest characters a search term may have. */
export const MIN_TERM_LENGTH = 2

/** Whether a text holds a term too short to search for, once normalized. */
export const hasShortTerm = (text: string) =>
  runs(text).some(chars => chars.length < MIN_TERM_LENGTH)

/** The terms of a name that can be searched for, or '' if none can. */
export const searchableTerms = (text: string) =>
  text
    .split(/\s+/)
    .filter(term => term !== '' && !hasShortTerm(term))
    .join(' ')

export const keywordMatch = (term: string) => textMatch('keywords', term)
export const reviewMatch = (term: string) => textMatch('reviews', term)

const hex = (text: string) =>
  Array.from(new TextEncoder().encode(text), byte => byte.toString(16).padStart(2, '0')).join('')

/** Tag tokens are ASCII letters and digits: a kind, then the name in hex. */
export const genreToken = (name: string) => `g${hex(name)}`
export const voiceActorToken = (name: string) => `v${hex(name)}`
export const ageToken = (code: number) => `a${code}`
/** Works with a review article on 同人音声の部屋. */
export const REVIEWED_TOKEN = 'reviewed'
/** Works with a review article of this score (0–10) on 同人音声の部屋. */
export const reviewRatingToken = (rating: number) => `s${rating}`
/** Every work, for a filter that only leaves works out. */
export const ALL_TOKEN = 'all'

/** One token of `tags`, as a query. */
export const tagMatch = (token: string) => `tags : ${token}`

export interface SearchSource {
  work_name: string
  circle: string | null
  series: string | null
  description: string | null
  /** Every credited name, whatever the role. */
  creators: string[]
  genres: string[]
  voice_actors: string[]
  age_category: number | null
  /** The text of the work's review articles, or null if it has none. */
  reviews: string | null
  /** The scores of the work's review articles, those that gave one. */
  review_ratings: number[]
}

/** The row of `work_fts` for a work. */
export const searchDocument = (work: SearchSource) => ({
  keywords: keywordTokens(
    [work.work_name, work.circle, work.series, work.description, ...work.creators]
      .filter(Boolean)
      .join('\n'),
  ),
  tags: [
    ALL_TOKEN,
    ...work.genres.map(genreToken),
    ...work.voice_actors.map(voiceActorToken),
    ...(work.age_category === null ? [] : [ageToken(work.age_category)]),
    ...(work.reviews === null ? [] : [REVIEWED_TOKEN]),
    ...[...new Set(work.review_ratings)].map(reviewRatingToken),
  ].join(' '),
  reviews: keywordTokens(work.reviews ?? ''),
})
