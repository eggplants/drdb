import { env } from 'cloudflare:workers'
import { type Db, d1Db } from './db'
import type { Limiter } from './search-limit'

/** The D1 database bound as `DB`, for the API and the pages. */
export const db = (): Db => d1Db(env.DB)

/**
 * The rate limiter bound as `SEARCH_LIMITER`, which counts each client's
 * searches. A Worker deployed or run without the binding has none.
 */
export const searchLimiter = (): Limiter | undefined => env.SEARCH_LIMITER
