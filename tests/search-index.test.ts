import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import {
  FTS_OPTIONS,
  hasShortTerm,
  keywordMatch,
  keywordTokens,
  normalizeText,
  searchDocument,
  searchableTerms,
} from '../src/server/search-index'

const TEXTS = [
  '耳かきと添い寝',
  '100%_癒しボイス\nサークルA',
  '【全編ささやき・安眠バイノーラル】真祖リゼの銀月夜伽 ～今夜は叱らず～',
  'Re:Zero "quoted" (parens) a-b_c*d',
  'ＡＳＭＲ　ｒｊ０１',
  'ガンマ が ガンマ',
  '😀絵文字😀',
  '姉',
  '',
]

const db = new Database(':memory:')
db.run(`CREATE VIRTUAL TABLE t USING fts5(keywords, tags, ${FTS_OPTIONS})`)
const insert = db.prepare('INSERT INTO t (rowid, keywords, tags) VALUES (?, ?, ?)')
for (const [i, text] of TEXTS.entries()) insert.run(i, keywordTokens(text), '')

const found = (term: string) =>
  db
    .query<{ rowid: number }, [string]>('SELECT rowid FROM t WHERE t MATCH ? ORDER BY rowid')
    .all(keywordMatch(term))
    .map(row => row.rowid)

const expected = (term: string) =>
  TEXTS.flatMap((text, i) => (normalizeText(text).includes(normalizeText(term)) ? [i] : []))

test('matches every substring exactly where includes() does', () => {
  const terms = new Set(['無い', 'zz', 'ガ', 'が', 'リゼの', '～今夜', 'a-b', '"', '%_', '🙂'])
  for (const text of TEXTS) {
    for (const run of normalizeText(text).split(/\s+/)) {
      const chars = Array.from(run)
      for (let start = 0; start < chars.length; start += 1) {
        for (let end = start + 1; end <= Math.min(chars.length, start + 5); end += 1) {
          terms.add(chars.slice(start, end).join(''))
        }
      }
    }
  }
  for (const term of terms) expect([term, found(term)]).toEqual([term, expected(term)])
})

test('finds terms of one character once normalized', () => {
  for (const text of ['姉', '耳 かき', '😀', 'ｶﾞ', 'a\tbc'])
    expect([text, hasShortTerm(text)]).toEqual([text, true])
  for (const text of ['', '耳かき 姉妹', '㌔', 'RJ01000001', '%_'])
    expect([text, hasShortTerm(text)]).toEqual([text, false])
  expect(searchableTerms('女性上位 x 逆NTR')).toBe('女性上位 逆NTR')
  expect(searchableTerms('Tanuki V')).toBe('Tanuki')
  expect(searchableTerms('律')).toBe('')
})

test('folds width and case on both sides', () => {
  expect(found('asmr')).toEqual([4])
  expect(found('ＲＪ０１')).toEqual([4])
  expect(found('ｒｅ：ｚｅｒｏ')).toEqual([3])
})

test('tags a work with each score of its articles once', () => {
  const work = {
    work_name: '作品',
    circle: null,
    series: null,
    description: null,
    creators: [],
    genres: [],
    voice_actors: [],
    age_category: null,
  }
  expect(searchDocument({ ...work, reviews: '本文', review_ratings: [9, 7, 9] }).tags).toBe(
    'all reviewed s9 s7',
  )
  // An article without a score leaves only `reviewed`
  expect(searchDocument({ ...work, reviews: '本文', review_ratings: [] }).tags).toBe('all reviewed')
  expect(searchDocument({ ...work, reviews: null, review_ratings: [] }).tags).toBe('all')
})
