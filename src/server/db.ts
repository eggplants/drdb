export type Param = string | number | null

export interface Query {
  sql: string
  params: Param[]
}

/** The rows of each query in a batch, typed by the caller. */
export type BatchRows<T extends unknown[]> = { [K in keyof T]: T[K][] }

/**
 * The little of D1 that drdb needs. The Worker passes D1 (`d1Db`); tests and
 * scripts pass bun:sqlite. Rows are typed by the caller, who knows what the
 * query selects.
 */
export interface Db {
  all<T>(query: Query): Promise<T[]>
  /** Runs read queries in one round trip and returns each one's rows. */
  batch<T extends unknown[]>(queries: { [K in keyof T]: Query }): Promise<BatchRows<T>>
}

export const sql = (text: string, ...params: Param[]): Query => ({ sql: text, params })

export const d1Db = (database: D1Database): Db => ({
  all: async <T>(query: Query) =>
    (
      await database
        .prepare(query.sql)
        .bind(...query.params)
        .all<T>()
    ).results,
  batch: async <T extends unknown[]>(queries: { [K in keyof T]: Query }) => {
    const statements = queries.map(query => database.prepare(query.sql).bind(...query.params))
    const results = await database.batch(statements)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the caller types the rows
    return results.map(result => result.results) as BatchRows<T>
  },
})
