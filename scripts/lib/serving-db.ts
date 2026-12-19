import type { Database } from 'bun:sqlite'
import { type SearchSource, normalizeText, searchDocument } from '../../src/server/search-index'
import { servingIndexes, servingSchema } from '../../src/server/serving-schema'

const https = (column: string) =>
  `CASE WHEN ${column} LIKE '//%' THEN 'https:' || ${column} ELSE nullif(${column}, '') END`

const jsonList = (select: string) => `(SELECT json_group_array(value) FROM (${select}))`

const strings = (json: string): string[] => {
  const value: unknown = JSON.parse(json)
  return Array.isArray(value) ? value.filter(item => typeof item === 'string') : []
}

const numbers = (json: string): number[] => {
  const value: unknown = JSON.parse(json)
  return Array.isArray(value) ? value.filter(item => typeof item === 'number') : []
}

/**
 * The `work_fts` row of every work in the serving tables, by `work.id`. The
 * index keeps no copy of its text, so an export makes the rows again, on the
 * connection that built the tables: the text of the review articles is only
 * in its `temp.review_text`.
 */
export function* searchDocuments(db: Database) {
  const rows = db
    .query<
      Omit<SearchSource, 'creators' | 'genres' | 'voice_actors' | 'review_ratings'> & {
        id: number
        creators: string
        genres: string
        voice_actors: string
        review_ratings: string
      },
      []
    >(
      `SELECT w.id, w.work_name, w.circle, w.series, w.description, w.creators, w.genres,
         w.voice_actors, w.age_category, r.text AS reviews,
         (SELECT json_group_array(DISTINCT v.rating) FROM review v
          WHERE v.product_id = w.product_id AND v.rating IS NOT NULL) AS review_ratings
       FROM work w LEFT JOIN temp.review_text r USING (product_id) ORDER BY w.id`,
    )
    .iterate()
  for (const row of rows) {
    const creators: unknown = JSON.parse(row.creators)
    const names =
      typeof creators === 'object' && creators !== null
        ? Object.values(creators).flatMap(value =>
            Array.isArray(value) ? value.filter(item => typeof item === 'string') : [],
          )
        : []
    yield {
      id: row.id,
      document: searchDocument({
        ...row,
        creators: names,
        genres: strings(row.genres),
        voice_actors: strings(row.voice_actors),
        review_ratings: numbers(row.review_ratings),
      }),
    }
  }
}

/** DLsite product IDs, as in `…/product_id/RJ01234567.html` and affiliate links. */
const PRODUCT_ID = /\b[BRV]J\d{6,8}\b/g

/** A tag or play of every article, once each, in the order the article lists them. */
const perPage = (table: 'tag' | 'play', value: string) => `
  SELECT page_id, json_group_array(value ORDER BY first) AS list FROM (
    SELECT page_id, ${value} AS value, min(rowid) AS first FROM rv.${table}
    WHERE ${table} <> '' GROUP BY page_id, value
  ) GROUP BY page_id`

/** Adjacent pairs of characters, as a work's name and an article's title share them. */
const charPairs = (text: string) =>
  new Set(
    text
      .split(/\s+/)
      .flatMap(run =>
        Array.from(run).flatMap((c, i, chars) => (i > 0 ? [`${chars[i - 1]}${c}`] : [])),
      ),
  )

const alike = (title: string, name: string) => {
  if (title === name) return true
  const pairs = charPairs(name)
  return [...charPairs(title)].some(pair => pairs.has(pair))
}

/**
 * The work each article reviews: of the works its links name, the one titled
 * like the article, else the first; later links tend to be packs that
 * include the work. An article whose title shares no two adjacent characters
 * with that work's name reviews something the snapshot lacks.
 */
function reviewedWorks(db: Database) {
  const names = new Map(
    db
      .query<{ product_id: string; work_name: string }, []>(
        'SELECT product_id, work_name FROM work',
      )
      .all()
      .map(row => [row.product_id, normalizeText(row.work_name)]),
  )
  const titles = new Map(
    db
      .query<{ page_id: number; title: string }, []>(
        'SELECT page_id, min(title) AS title FROM rv.page GROUP BY page_id',
      )
      .all()
      .map(row => [row.page_id, normalizeText(row.title)]),
  )
  const linked = new Map<number, string[]>()
  const links = db
    .query<{ page_id: number; buy_link: string }, []>(
      'SELECT page_id, buy_link FROM rv.link ORDER BY rowid',
    )
    .iterate()
  for (const { page_id, buy_link } of links) {
    const ids = linked.get(page_id) ?? []
    for (const [id] of buy_link.matchAll(PRODUCT_ID)) {
      if (names.has(id) && !ids.includes(id)) ids.push(id)
    }
    if (ids.length > 0) linked.set(page_id, ids)
  }
  return Array.from(linked).flatMap(([pageId, ids]) => {
    const title = titles.get(pageId) ?? ''
    const productId = ids.find(id => names.get(id) === title) ?? ids[0] ?? ''
    return alike(title, names.get(productId) ?? '') ? [{ pageId, productId }] : []
  })
}

/** The items of a JSON list column, one per line. */
const lines = (list: string) =>
  `coalesce((SELECT group_concat(value, char(10)) FROM json_each(${list})), '')`

/**
 * Fills `review` from a doonroom_db database attached as `rv`, and
 * `temp.review_text` with the text of each work's articles (title, tags,
 * plays and body, oldest article first) for the index. An article filed
 * under both categories appears twice there; its score is 99 when it has
 * none. Returns when the newest of them was posted (JST).
 */
function buildReviews(db: Database) {
  db.run('CREATE TEMP TABLE page_work (page_id INTEGER PRIMARY KEY, product_id TEXT NOT NULL)')
  const insert = db.prepare('INSERT INTO page_work VALUES (?, ?)')
  for (const { pageId, productId } of reviewedWorks(db)) insert.run(pageId, productId)
  db.run(`CREATE TEMP TABLE page_tags AS
    ${perPage('tag', "CASE WHEN tag LIKE '#%' THEN substr(tag, 2) ELSE tag END")}`)
  db.run(`CREATE TEMP TABLE page_plays AS ${perPage('play', 'play')}`)
  db.run(`CREATE TEMP TABLE article AS
    SELECT page_id, min(article_link) AS url, min(title) AS title, min(body) AS body,
      min(post_date) AS post_date, min(rating) AS rating
    FROM rv.page WHERE page_id IN (SELECT page_id FROM temp.page_work) GROUP BY page_id`)
  db.run(`
    INSERT INTO review
    SELECT pw.product_id, a.page_id, a.url, CASE WHEN a.rating BETWEEN 0 AND 10 THEN a.rating END
    FROM temp.article a JOIN temp.page_work pw USING (page_id)
  `)
  db.run(`
    INSERT INTO temp.review_text
    SELECT product_id, group_concat(text, char(10)) FROM (
      SELECT pw.product_id,
        concat_ws(char(10), a.title, ${lines('t.list')}, ${lines('pl.list')}, a.body) AS text
      FROM temp.article a
      JOIN temp.page_work pw USING (page_id)
      LEFT JOIN temp.page_tags t USING (page_id)
      LEFT JOIN temp.page_plays pl USING (page_id)
      ORDER BY a.post_date, a.page_id
    ) GROUP BY product_id
  `)
  const newest = db
    .query<{ posted: string | null }, []>(
      "SELECT datetime(max(post_date), 'unixepoch', '+9 hours') AS posted FROM temp.article",
    )
    .get()
  for (const table of ['page_work', 'page_tags', 'page_plays', 'article']) {
    db.run(`DROP TABLE temp.${table}`)
  }
  return newest?.posted ?? null
}

/**
 * Fills the serving tables in `main` from a dojinvoice_db snapshot attached
 * as `src` and, if one is attached as `rv`, a doonroom_db database.
 */
export function buildServingDb(db: Database, builtAt = new Date().toISOString()) {
  const reviews = db.query("SELECT 1 FROM pragma_database_list WHERE name = 'rv'").get() !== null
  db.run(servingSchema())
  db.run('DROP TABLE IF EXISTS temp.review_text')
  db.run('CREATE TEMP TABLE review_text (product_id TEXT PRIMARY KEY, text TEXT NOT NULL)')
  db.transaction(() => {
    // Newest first, as `ORDER BY regist_date DESC, product_id DESC` would
    db.run(`
      INSERT INTO work
      SELECT
        row_number() OVER (
          ORDER BY nullif(w.regist_date, '') DESC, w.product_id DESC
        ),
        w.product_id,
        w.work_name,
        nullif(w.circle, ''),
        nullif(w.maker_id, ''),
        w.age_category,
        ${https('w.work_image')},
        coalesce(
          nullif(w.work_url, ''),
          'https://www.dlsite.com/maniax/work/=/product_id/' || w.product_id || '.html'
        ),
        nullif(w.regist_date, ''),
        s.price,
        s.official_price,
        s.discount_rate,
        s.dl_count,
        s.wishlist_count,
        s.rate_average,
        s.rate_count,
        s.review_count,
        nullif(w.site_id, ''),
        nullif(w.series, ''),
        nullif(w.description, ''),
        nullif(w.file_size, ''),
        w.file_size_bytes,
        nullif(s.fetched_at, ''),
        ${jsonList('SELECT genre AS value FROM src.work_genre WHERE product_id = w.product_id ORDER BY genre')},
        ${jsonList("SELECT name AS value FROM src.work_creator WHERE product_id = w.product_id AND role = 'voice_actor' ORDER BY name")},
        (
          SELECT json_group_object(role, json(names)) FROM (
            SELECT role, json_group_array(name) AS names FROM (
              SELECT role, name FROM src.work_creator
              WHERE product_id = w.product_id ORDER BY role, name
            ) GROUP BY role
          )
        ),
        ${jsonList('SELECT file_format AS value FROM src.work_file_format WHERE product_id = w.product_id ORDER BY file_format')},
        ${jsonList('SELECT event AS value FROM src.work_event WHERE product_id = w.product_id ORDER BY event')},
        ${jsonList(`SELECT ${https('url')} AS value FROM src.work_sample_image WHERE product_id = w.product_id ORDER BY idx`)}
      FROM src.work w LEFT JOIN src.work_stat s ON s.product_id = w.product_id
    `)

    // The snapshot lacks the circle name of its newest works; a circle's
    // other works give its latest name (a bare column next to max() comes
    // from the row with the maximum)
    db.run(`CREATE TEMP TABLE maker_name (maker_id TEXT PRIMARY KEY, name TEXT NOT NULL)`)
    db.run(`INSERT INTO maker_name
      SELECT maker_id, circle FROM (
        SELECT maker_id, circle, max(coalesce(regist_date, '')) FROM work
        WHERE maker_id IS NOT NULL AND circle IS NOT NULL GROUP BY maker_id
      )`)
    db.run(`UPDATE work SET circle = (
        SELECT name FROM maker_name WHERE maker_name.maker_id = work.maker_id
      ) WHERE circle IS NULL`)

    const lastReviewAt = reviews ? buildReviews(db) : null

    const insert = db.prepare(
      'INSERT INTO work_fts (rowid, keywords, tags, reviews) VALUES (?, ?, ?, ?)',
    )
    for (const { id, document } of searchDocuments(db)) {
      insert.run(id, document.keywords, document.tags, document.reviews)
    }

    db.run(`INSERT INTO genre
      SELECT genre, count(*) FROM src.work_genre
      WHERE product_id IN (SELECT product_id FROM work) GROUP BY genre`)
    db.run(`INSERT INTO creator
      SELECT role, name, count(DISTINCT product_id) FROM src.work_creator
      WHERE product_id IN (SELECT product_id FROM work) GROUP BY role, name`)
    db.run(`INSERT INTO circle
      SELECT w.maker_id, m.name, count(*) FROM work w JOIN maker_name m USING (maker_id)
      GROUP BY w.maker_id`)

    const meta = db.prepare('INSERT INTO meta VALUES (?, ?)')
    const one = (query: string) =>
      db.query<{ value: string | number | null }, []>(query).get()?.value ?? null
    meta.run('works', one('SELECT count(*) AS value FROM work'))
    meta.run('genres', one('SELECT count(*) AS value FROM genre'))
    meta.run(
      'voice_actors',
      one("SELECT count(*) AS value FROM creator WHERE role = 'voice_actor'"),
    )
    meta.run('circles', one('SELECT count(*) AS value FROM circle'))
    meta.run('oldest_release', one('SELECT min(regist_date) AS value FROM work'))
    meta.run('newest_release', one('SELECT max(regist_date) AS value FROM work'))
    meta.run('last_crawl_at', one("SELECT value FROM src.crawl_state WHERE key = 'last_crawl_at'"))
    meta.run('reviews', one('SELECT count(DISTINCT page_id) AS value FROM review'))
    meta.run('reviewed_works', one('SELECT count(DISTINCT product_id) AS value FROM review'))
    meta.run('last_review_at', lastReviewAt)
    meta.run('built_at', builtAt)
  })()
  db.run('DROP TABLE temp.maker_name')
  db.run(servingIndexes())
}
