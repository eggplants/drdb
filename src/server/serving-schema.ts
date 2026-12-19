import { FTS_OPTIONS } from './search-index'

/**
 * The tables drdb serves from D1, derived from a dojinvoice_db snapshot by
 * `scripts/build-db.ts`.
 *
 * Each work is one row: its price and counts are inlined, and its tags and
 * creators are JSON arrays, so that a search page is one query. `work.id`
 * numbers the works newest first. `work_fts`
 * (`search-index.ts`) finds works by keyword, tag, voice actor, age
 * category and the text and score of their review articles; its rowid is
 * `work.id`.
 * `review` holds the link and score of each article of 同人音声の部屋 (from
 * doonroom_db) on a work, but none of its text. The lists (`genre`,
 * `creator`, `circle`) and `meta` are counted ahead of time.
 *
 * `{suffix}` lets an import build the tables under other names and swap them
 * in at the end.
 */
export const SERVING_TABLES = [
  'work',
  'work_fts',
  'review',
  'genre',
  'creator',
  'circle',
  'meta',
] as const

/** Tables of earlier versions, which an import drops. */
export const RETIRED_TABLES = ['work_genre', 'work_voice_actor'] as const

export const servingSchema = (suffix = '') => `
CREATE TABLE work${suffix} (
  id              INTEGER PRIMARY KEY,
  product_id      TEXT NOT NULL UNIQUE,
  work_name       TEXT NOT NULL,
  circle          TEXT,
  maker_id        TEXT,
  age_category    INTEGER,
  work_image      TEXT,
  work_url        TEXT NOT NULL,
  regist_date     TEXT,
  price           INTEGER,
  official_price  INTEGER,
  discount_rate   INTEGER,
  dl_count        INTEGER,
  wishlist_count  INTEGER,
  rate_average    REAL,
  rate_count      INTEGER,
  review_count    INTEGER,
  site_id         TEXT,
  series          TEXT,
  description     TEXT,
  file_size       TEXT,
  file_size_bytes INTEGER,
  stat_fetched_at TEXT,
  genres          TEXT NOT NULL,
  voice_actors    TEXT NOT NULL,
  creators        TEXT NOT NULL,
  file_formats    TEXT NOT NULL,
  events          TEXT NOT NULL,
  sample_images   TEXT NOT NULL
);
CREATE VIRTUAL TABLE work_fts${suffix} USING fts5(keywords, tags, reviews, ${FTS_OPTIONS});
CREATE TABLE review${suffix} (
  product_id TEXT NOT NULL,
  page_id    INTEGER NOT NULL,
  url        TEXT NOT NULL,
  rating     INTEGER,
  PRIMARY KEY (product_id, page_id)
) WITHOUT ROWID;
CREATE TABLE genre${suffix} (
  name  TEXT PRIMARY KEY,
  count INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE creator${suffix} (
  role  TEXT NOT NULL,
  name  TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (role, name)
) WITHOUT ROWID;
CREATE TABLE circle${suffix} (
  maker_id TEXT PRIMARY KEY,
  name     TEXT NOT NULL,
  count    INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE meta${suffix} (
  key   TEXT PRIMARY KEY,
  value TEXT
) WITHOUT ROWID;
`

/**
 * Indexes for the sort orders, the release date range and exact-match
 * filters. An import creates them after its tables replace the old ones,
 * whose indexes go with them: index names are global.
 */
export const servingIndexes = () => `
CREATE INDEX work_regist_date_idx ON work (regist_date, product_id);
CREATE INDEX work_dl_count_idx ON work (dl_count, product_id);
CREATE INDEX work_rating_idx ON work (rate_average, rate_count, product_id);
CREATE INDEX work_review_count_idx ON work (review_count, product_id);
CREATE INDEX work_wishlist_count_idx ON work (wishlist_count, product_id);
CREATE INDEX work_price_idx ON work (price, product_id);
CREATE INDEX work_circle_idx ON work (circle);
CREATE INDEX work_maker_id_idx ON work (maker_id);
CREATE INDEX creator_count_idx ON creator (role, count);
CREATE INDEX circle_count_idx ON circle (count);
`
