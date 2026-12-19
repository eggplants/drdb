/**
 * The little of a Workers rate limiter that drdb needs. The Worker passes the
 * binding; tests pass their own.
 */
export interface Limiter {
  limit(options: { key: string }): Promise<{ success: boolean }>
}

/**
 * Whose searches are counted together: an IPv4 address, or the /64 of an IPv6
 * one. A subscriber is usually given a whole /64 and can change its address
 * within it at will.
 */
export function clientKey(address: string): string {
  if (!address.includes(':')) return address
  // An IPv4 address written into an IPv6 one (::ffff:192.0.2.1) is that IPv4 client
  const last = address.slice(address.lastIndexOf(':') + 1)
  if (last.includes('.')) return last
  const [head = '', tail] = address.split('::')
  const groups = head === '' ? [] : head.split(':')
  if (tail !== undefined) {
    const rest = tail === '' ? [] : tail.split(':')
    const zeros = Array.from({ length: 8 - groups.length - rest.length }, () => '0')
    groups.push(...zeros, ...rest)
  }
  const network = groups.slice(0, 4).map(group => Number.parseInt(group, 16).toString(16))
  return `${network.join(':')}::/64`
}

/**
 * Counts a search of the client that sent `request`, and tells whether it may
 * run: not once the client is past the limiter's rate (`SEARCH_RATE`).
 *
 * Cloudflare sets `CF-Connecting-IP` on every request, whatever the client
 * sent. Where there is none (the dev server, tests) or no limiter, and when
 * the limiter fails, the search runs: counting everyone as one client would
 * refuse them all, and the zone's rate limiting rule still applies.
 */
export async function admitSearch(limiter: Limiter | undefined, request: Request) {
  const address = request.headers.get('cf-connecting-ip')
  if (!limiter || !address) return true
  try {
    const { success } = await limiter.limit({ key: clientKey(address) })
    return success
  } catch (error) {
    console.error('search limiter failed', error)
    return true
  }
}
