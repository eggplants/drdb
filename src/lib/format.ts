const integer = new Intl.NumberFormat('ja-JP')

export const formatNumber = (value: number | null) => (value === null ? '—' : integer.format(value))

export const formatYen = (value: number | null) =>
  value === null ? '—' : `${integer.format(value)} 円`

/** `2026-02-10 12:00:00` → `2026-02-10` */
export const formatDate = (value: string | null) => value?.slice(0, 10) ?? '—'

export const formatRating = (average: number | null, count: number | null) =>
  average === null ? '—' : `${average.toFixed(2)}（${formatNumber(count)} 件）`

const MAIN_IMAGE = /^(https:\/\/img\.dlsite\.jp)\/modpub\/(images2\/.+_img_main)\.jpg$/

/**
 * DLsite serves its main images (560×420) in smaller sizes under `/resize/`;
 * the `srcset` lets a card pick one that fits.
 */
export function thumbnailSrcset(url: string | null): string | undefined {
  const match = url ? MAIN_IMAGE.exec(url) : null
  if (!match) return undefined
  const [, host, path] = match
  return `${host}/resize/${path}_240x240.jpg 240w, ${host}/resize/${path}_300x300.jpg 300w, ${url} 560w`
}
