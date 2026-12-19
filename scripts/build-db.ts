/**
 * Turns a dojinvoice_db snapshot into drdb's serving tables.
 *
 *   bun scripts/build-db.ts [--source .data/dojinvoice.db] [--reviews .data/doonroom.db]
 *     [--out .data]
 *
 * The doonroom_db database (`--reviews`) adds the review articles of
 * 同人音声の部屋: their links and scores, and their text to the index only.
 * Without the file, `review` stays empty.
 * Writes `drdb.sqlite`, the tables as a SQLite file, and `d1/NNNN_drdb.sql`,
 * the statements that load them into D1, in parts small enough to apply one
 * at a time as local migrations. Run in order (or concatenated, for a remote
 * import), they fill every table under a `__next` name before replacing the
 * old ones, so an import that fails part way leaves the old data in place.
 * The indexes come last; running the same SQL twice gives the same tables.
 */
import { Database } from 'bun:sqlite'
import { closeSync, existsSync, mkdirSync, openSync, rmSync, statSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import {
  RETIRED_TABLES,
  SERVING_TABLES,
  servingIndexes,
  servingSchema,
} from '../src/server/serving-schema'
import { buildServingDb, searchDocuments } from './lib/serving-db'

/** D1 rejects statements over 100 KB. */
const MAX_STATEMENT_BYTES = 90_000
/** `cf d1 migrations apply` holds a whole file in memory. */
const MAX_PART_BYTES = 8_000_000
const NEXT = '__next'

const { values } = parseArgs({
  options: {
    source: { type: 'string', default: '.data/dojinvoice.db' },
    reviews: { type: 'string', default: '.data/doonroom.db' },
    out: { type: 'string', default: '.data' },
  },
})

const sqlLiteral = (value: unknown): string => {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`
  throw new TypeError(`no SQL literal for ${typeof value}`)
}

/** Multi-row INSERTs of `rows` into `table__next`, each under D1's statement limit. */
function* insertStatements(
  table: string,
  columns: readonly string[],
  rows: Iterable<readonly unknown[]>,
): Generator<string> {
  const head = `INSERT INTO ${table}${NEXT} (${columns.join(', ')}) VALUES\n`
  let tuples: string[] = []
  let bytes = 0
  for (const row of rows) {
    const tuple = `(${row.map(sqlLiteral).join(', ')})`
    const size = Buffer.byteLength(tuple) + 2
    if (size > MAX_STATEMENT_BYTES) {
      throw new Error(`a row of ${table} takes ${size} bytes, over ${MAX_STATEMENT_BYTES}`)
    }
    if (tuples.length > 0 && bytes + size > MAX_STATEMENT_BYTES) {
      yield `${head}${tuples.join(',\n')};\n`
      tuples = []
      bytes = 0
    }
    tuples.push(tuple)
    bytes += size
  }
  if (tuples.length > 0) yield `${head}${tuples.join(',\n')};\n`
}

function* columnValues(db: Database, table: string, columns: readonly string[]) {
  for (const row of db.query<Record<string, unknown>, []>(`SELECT * FROM ${table}`).iterate()) {
    yield columns.map(column => row[column])
  }
}

function* searchRows(db: Database) {
  for (const { id, document } of searchDocuments(db)) {
    yield [id, document.keywords, document.tags, document.reviews]
  }
}

/** The rows of a serving table; `work_fts` keeps no text, so its rows are made again. */
function tableRows(db: Database, table: string) {
  if (table === 'work_fts') {
    return { columns: ['rowid', 'keywords', 'tags', 'reviews'], rows: searchRows(db) }
  }
  const columns = db
    .query<{ name: string }, []>(`SELECT name FROM pragma_table_info('${table}')`)
    .all()
    .map(column => column.name)
  return { columns, rows: columnValues(db, table, columns) }
}

const started = performance.now()
mkdirSync(values.out, { recursive: true })
const sqlitePath = join(values.out, 'drdb.sqlite')
const sqlDir = join(values.out, 'd1')
for (const path of [sqlitePath, `${sqlitePath}-wal`, `${sqlitePath}-shm`, sqlDir]) {
  rmSync(path, { force: true, recursive: true })
}
mkdirSync(sqlDir)

const db = new Database(sqlitePath, { create: true, strict: true })
db.run('ATTACH DATABASE ? AS src', [values.source])
const reviews = existsSync(values.reviews)
if (reviews) db.run('ATTACH DATABASE ? AS rv', [values.reviews])
else console.warn(`${values.reviews} not found: building without review articles`)
buildServingDb(db)
db.run('DETACH DATABASE src')
if (reviews) db.run('DETACH DATABASE rv')

const builtAt = db
  .query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'built_at'")
  .get()

const parts: string[] = []
let out: number | undefined
let partBytes = 0
/** Appends a statement, starting a new part when the current one is full. */
const write = (text: string) => {
  const bytes = Buffer.byteLength(text)
  if (out === undefined || partBytes + bytes > MAX_PART_BYTES) {
    if (out !== undefined) closeSync(out)
    const path = join(sqlDir, `${String(parts.length + 1).padStart(4, '0')}_drdb.sql`)
    parts.push(path)
    out = openSync(path, 'w')
    partBytes = 0
  }
  writeSync(out, text)
  partBytes += bytes
}

write(`-- drdb serving tables, built ${builtAt?.value}\n`)
for (const table of SERVING_TABLES) write(`DROP TABLE IF EXISTS ${table}${NEXT};\n`)
write(servingSchema(NEXT))
let statements = 0
for (const table of SERVING_TABLES) {
  const { columns, rows } = tableRows(db, table)
  for (const statement of insertStatements(table, columns, rows)) {
    write(statement)
    statements += 1
  }
}
for (const table of SERVING_TABLES) {
  write(`DROP TABLE IF EXISTS ${table};\nALTER TABLE ${table}${NEXT} RENAME TO ${table};\n`)
}
for (const table of RETIRED_TABLES) write(`DROP TABLE IF EXISTS ${table};\n`)
write(servingIndexes())
if (out !== undefined) closeSync(out)
db.close()

// work_fts, without content or sizes, cannot be scanned: it has a row per work
const counts = Object.fromEntries(
  SERVING_TABLES.filter(table => table !== 'work_fts').map(table => {
    const check = new Database(sqlitePath, { readonly: true })
    const n = check.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${table}`).get()?.n
    check.close()
    return [table, n]
  }),
)
console.log(
  JSON.stringify(
    {
      sqlite: sqlitePath,
      sql: sqlDir,
      sql_parts: parts.length,
      sql_bytes: parts.reduce((sum, path) => sum + statSync(path).size, 0),
      insert_statements: statements,
      rows: counts,
      seconds: Math.round((performance.now() - started) / 100) / 10,
    },
    null,
    2,
  ),
)
