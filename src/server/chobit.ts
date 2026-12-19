import { z } from 'zod'

/**
 * The trial players of a work on chobit.cc, as DLsite's work pages embed
 * them. dojinvoice_db does not record them, so a work page asks DLsite's API
 * while it is made: the API sends no CORS headers, which keeps browsers from
 * asking it themselves.
 */
export interface ChobitEmbed {
  url: string
  width: number
  height: number
}

const API = 'https://www.dlsite.com/api/product/fetchChobitEmbed/'
/** Only chobit.cc's own player goes into the page's frames. */
const EMBED_URL = /^https:\/\/chobit\.cc\/embed\//
/** The answers are kept for a day: players are seldom added or taken away. */
const CACHE_NAME = 'drdb-chobit'
const CACHE_SECONDS = 86_400
/** How long a page waits for DLsite before it goes without the player. */
const TIMEOUT_MS = 2_000

const ChobitAnswer = z.object({
  works: z.array(
    z.object({
      embed_url: z.string(),
      embed_width: z.int().positive(),
      embed_height: z.int().positive(),
    }),
  ),
})

/** The players in an answer of DLsite's API, or null if it is not one. */
export function parseChobitEmbeds(answer: unknown): ChobitEmbed[] | null {
  const parsed = ChobitAnswer.safeParse(answer)
  if (!parsed.success) return null
  return parsed.data.works
    .filter(work => EMBED_URL.test(work.embed_url))
    .map(work => ({ url: work.embed_url, width: work.embed_width, height: work.embed_height }))
}

/**
 * The players of a work, none if it has none or DLsite does not answer in
 * time. The Cache API keeps DLsite's answers in each data center: `fetch`
 * cannot keep them longer than DLsite, another Cloudflare zone, allows.
 * Only answers of the expected shape are kept.
 */
export async function chobitEmbeds(productId: string): Promise<ChobitEmbed[]> {
  const url = `${API}${encodeURIComponent(productId)}`
  try {
    const cache = await caches.open(CACHE_NAME)
    const cached = await cache.match(url)
    if (cached) return parseChobitEmbeds(await cached.json()) ?? []

    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!res.ok) {
      console.warn(`chobit: DLsite answered ${res.status} for ${productId}`)
      return []
    }
    const answer: unknown = await res.json()
    const embeds = parseChobitEmbeds(answer)
    if (embeds === null) {
      console.warn(`chobit: unexpected answer for ${productId}`)
      return []
    }
    await cache.put(
      url,
      Response.json(answer, { headers: { 'Cache-Control': `max-age=${CACHE_SECONDS}` } }),
    )
    return embeds
  } catch (error) {
    console.warn(`chobit: no answer for ${productId}`, error)
    return []
  }
}
