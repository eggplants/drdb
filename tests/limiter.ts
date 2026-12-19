import type { Limiter } from '../src/server/search-limit'

/**
 * A limiter that allows each key `limit` calls, standing in for the Workers
 * binding within one period: like it, a refused call is not counted.
 */
export function countingLimiter(limit: number) {
  const counts = new Map<string, number>()
  const limiter: Limiter = {
    limit: async ({ key }) => {
      const count = counts.get(key) ?? 0
      if (count >= limit) return { success: false }
      counts.set(key, count + 1)
      return { success: true }
    },
  }
  return { limiter, counts }
}

/** A request as Cloudflare hands it to the Worker, from `address`. */
export const from = (address: string): RequestInit => ({
  headers: { 'CF-Connecting-IP': address },
})
