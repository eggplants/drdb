import type { Database } from 'bun:sqlite'
import type { BatchRows, Db, Param, Query } from '../src/server/db'

/** A `Db` over bun:sqlite, standing in for D1 in tests. */
export const sqliteDb = (db: Database): Db => ({
  all: async <T>(query: Query) => db.query<T, Param[]>(query.sql).all(...query.params),
  batch: async <T extends unknown[]>(queries: { [K in keyof T]: Query }) =>
    queries.map(query => db.query(query.sql).all(...query.params)) as BatchRows<T>,
})
