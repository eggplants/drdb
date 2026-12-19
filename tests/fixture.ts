import { Database } from 'bun:sqlite'
import { buildServingDb } from '../scripts/lib/serving-db'
import type { Db } from '../src/server/db'
import { sqliteDb } from './sqlite-db'

/** The tables of dojinvoice_db (`dojinvoice_db/db.py`) that drdb reads, attached as `src`. */
const SCHEMA = `
create table src.work (
    product_id         text primary key,
    site_id            text,
    maker_id           text,
    work_name          text not null,
    work_name_masked   text,
    age_category       integer,
    work_type          text,
    book_type          text,
    work_image         text,
    regist_date        text,
    announce_date      text,
    modified_date      text,
    series             text,
    circle             text,
    brand              text,
    publisher          text,
    label              text,
    description        text,
    file_size          text,
    file_size_bytes    integer,
    page_count         integer,
    work_url           text,
    first_seen_at      text not null,
    summary_fetched_at text,
    detail_fetched_at  text
);
create table src.work_stat (
    product_id        text primary key references work (product_id) on delete cascade,
    price             integer,
    price_without_tax integer,
    official_price    integer,
    discount_rate     integer,
    dl_count          integer,
    wishlist_count    integer,
    rate_average      real,
    rate_count        integer,
    review_count      integer,
    is_sale           integer,
    is_discount       integer,
    fetched_at        text not null
);
create table src.work_creator (
    product_id text not null references work (product_id) on delete cascade,
    role       text not null,
    name       text not null,
    primary key (product_id, role, name)
);
create table src.work_genre (
    product_id text not null references work (product_id) on delete cascade,
    genre      text not null,
    primary key (product_id, genre)
);
create table src.work_file_format (
    product_id  text not null references work (product_id) on delete cascade,
    file_format text not null,
    primary key (product_id, file_format)
);
create table src.work_event (
    product_id text not null references work (product_id) on delete cascade,
    event      text not null,
    primary key (product_id, event)
);
create table src.work_sample_image (
    product_id text not null references work (product_id) on delete cascade,
    idx        integer not null,
    url        text not null,
    primary key (product_id, idx)
);
create table src.crawl_state (
    key   text primary key,
    value text
);
`

/** doonroom_db's tables (`doonroom_db/database.py`), attached as `rv`. */
const REVIEW_SCHEMA = `
create table rv.page (
  page_id integer, article_link text, post_date integer, title text, body text,
  rating integer, category text, type text
);
create table rv.link (page_id integer, buy_link text, type text);
create table rv.tag (page_id integer, tag text);
create table rv.play (page_id integer, play text);
`

const DLSITE = 'https://www.dlsite.com/maniax/work/=/product_id'

/**
 * Articles of 同人音声の部屋: 101 reviews RJ01000001 and links a pack; 102 is
 * filed under both categories, has no score (99) and an affiliate link; 103
 * links another work first but is titled like RJ01000002; 104 reviews a work
 * the snapshot lacks, 105 links DMM only, and 106 links RJ01000004 but shares
 * nothing with its name (a related work).
 */
function insertReviews(db: Database) {
  db.run(REVIEW_SCHEMA)
  db.run(`insert into rv.page values
    (101, 'https://doonroom.blog.jp/archives/101.html', 1767225600, '耳かきと添い寝', 'カウントダウンで眠る', 9, '9点', 'dojin'),
    (102, 'https://doonroom.blog.jp/archives/102.html', 1769904000, '囁きの夜', 'ゆっくり話す', 99, '8点', 'dojin'),
    (102, 'https://doonroom.blog.jp/archives/102.html', 1769904000, '囁きの夜', 'ゆっくり話す', 99, '8点.', 'hypno'),
    (103, 'https://doonroom.blog.jp/archives/103.html', 1772323200, '100%_癒しボイス', '本文', 7, '7点', 'dojin'),
    (104, 'https://doonroom.blog.jp/archives/104.html', 1772323200, '収録外', '本文', 8, '8点', 'dojin'),
    (105, 'https://doonroom.blog.jp/archives/105.html', 1772323200, 'DMM のみ', '本文', 8, '8点', 'dojin'),
    (106, 'https://doonroom.blog.jp/archives/106.html', 1772323200, '別の作品', '本文', 8, '8点', 'dojin')`)
  db.run(`insert into rv.link values
    (101, '${DLSITE}/RJ01000001.html', 'dlsite'),
    (101, '${DLSITE}/RJ01000002.html', 'dlsite'),
    (102, 'https://dlaf.jp/maniax/work/=/product_id/RJ01000003.html', 'other'),
    (102, 'https://dlaf.jp/maniax/work/=/product_id/RJ01000003.html', 'other'),
    (103, '${DLSITE}/RJ01000001.html', 'dlsite'),
    (103, '${DLSITE}/RJ01000002.html', 'dlsite'),
    (104, '${DLSITE}/RJ09999999.html', 'dlsite'),
    (105, 'https://www.dmm.co.jp/dc/doujin/-/detail/=/cid=d_1/', 'dmm'),
    (106, '${DLSITE}/RJ01000004.html', 'dlsite')`)
  db.run(`insert into rv.tag values
    (101, '#癒し'), (101, '#耳かき'), (101, '#癒し'), (102, '#ささやき'), (102, '#ささやき')`)
  db.run(`insert into rv.play values (101, '耳かき'), (101, '添い寝'), (102, '囁き')`)
}

export interface FixtureWork {
  id: string
  name: string
  circle: string | null
  maker: string
  age: 1 | 2 | 3
  /** Empty for a work without a release date. */
  date: string
  price: number | null
  dl: number | null
  rate: number | null
  genres: string[]
  actors: string[]
  description?: string
}

const WORKS: FixtureWork[] = [
  {
    id: 'RJ01000001',
    name: '耳かきと添い寝',
    circle: 'サークルA',
    maker: 'RG00001',
    age: 1,
    date: '2026-01-10 00:00:00',
    price: 550,
    dl: 1000,
    rate: 4.8,
    genres: ['ASMR', '癒し', '耳かき'],
    actors: ['声優A'],
  },
  {
    id: 'RJ01000002',
    name: '100%_癒しボイス',
    circle: 'サークルA',
    maker: 'RG00001',
    age: 3,
    date: '2026-02-10 12:00:00',
    price: 1100,
    dl: 300,
    rate: null,
    genres: ['ASMR', '癒し', 'バイノーラル/ダミヘ'],
    actors: ['声優A', '声優B'],
  },
  {
    id: 'RJ01000003',
    name: '囁きの夜',
    circle: 'サークルB',
    maker: 'RG00002',
    age: 3,
    date: '2026-03-01 00:00:00',
    price: 2200,
    dl: null,
    rate: 4.2,
    genres: ['ASMR', 'バイノーラル/ダミヘ'],
    actors: ['声優B'],
    description: 'ゆっくり耳かきをする話',
  },
  {
    id: 'RJ01000004',
    name: '朗読集',
    circle: 'サークルC',
    maker: 'RG00003',
    age: 2,
    date: '2025-12-24 00:00:00',
    price: 330,
    dl: 50,
    rate: 3.9,
    genres: ['朗読'],
    actors: ['声優C'],
  },
]

/**
 * A dojinvoice_db snapshot with `works` and, with `reviews`, a doonroom_db
 * database, turned into the serving tables.
 */
export function createFixtureDb(works: FixtureWork[] = WORKS, { reviews = true } = {}): Db {
  const db = new Database(':memory:', { strict: true })
  db.run("ATTACH DATABASE ':memory:' AS src")
  db.run(SCHEMA)
  if (reviews) {
    db.run("ATTACH DATABASE ':memory:' AS rv")
    insertReviews(db)
  }
  const insertWork = db.prepare(
    `insert into src.work (product_id, site_id, maker_id, work_name, age_category, work_type,
       work_image, regist_date, series, circle, description, file_size, file_size_bytes,
       work_url, first_seen_at)
     values ($id, 'maniax', $maker, $name, $age, 'SOU', $image, $date, '', $circle,
       $description, '100MB', 100000000, $url, '2026-01-01 00:00:00+09:00')`,
  )
  const insertStat = db.prepare(
    `insert into src.work_stat (product_id, price, official_price, discount_rate, dl_count,
       wishlist_count, rate_average, rate_count, review_count, fetched_at)
     values ($id, $price, $price, 0, $dl, 10, $rate, 5, 1, '2026-01-01 00:00:00+09:00')`,
  )
  const insertGenre = db.prepare('insert into src.work_genre values ($id, $genre)')
  const insertCreator = db.prepare('insert into src.work_creator values ($id, $role, $name)')
  db.transaction(() => {
    for (const w of works) {
      insertWork.run({
        id: w.id,
        maker: w.maker,
        name: w.name,
        age: w.age,
        image: `//img.dlsite.jp/modpub/images2/work/doujin/RJ01001000/${w.id}_img_main.jpg`,
        date: w.date,
        circle: w.circle,
        description: w.description ?? w.name,
        url: `https://www.dlsite.com/maniax/work/=/product_id/${w.id}.html`,
      })
      insertStat.run({ id: w.id, price: w.price, dl: w.dl, rate: w.rate })
      for (const genre of w.genres) insertGenre.run({ id: w.id, genre })
      for (const name of w.actors) insertCreator.run({ id: w.id, role: 'voice_actor', name })
    }
    db.run("insert into src.work_creator values ('RJ01000001', 'scenario', 'シナリオ担当')")
    db.run("insert into src.work_file_format values ('RJ01000001', 'WAV')")
    db.run("insert into src.work_event values ('RJ01000001', 'コミックマーケット105')")
    db.run(
      "insert into src.work_sample_image values ('RJ01000001', 1, '//img.dlsite.jp/smp2.jpg'), ('RJ01000001', 0, '//img.dlsite.jp/smp1.jpg')",
    )
    db.run("insert into src.crawl_state values ('last_crawl_at', '2026-12-02 13:09:14+00:00')")
  })()
  buildServingDb(db, '2026-12-03T00:00:00.000Z')
  return sqliteDb(db)
}
