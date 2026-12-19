/**
 * Loads the SQL from `build-db.ts` into the remote D1 database through D1's
 * import API: the file is too large for `cf d1 query`.
 *
 *   CLOUDFLARE_ACCOUNT_ID=… CLOUDFLARE_API_TOKEN=… bun scripts/d1-import.ts [--dir .data/d1]
 *
 * The token needs D1 edit permission. The database is the one bound in
 * cloudflare.config.ts. While D1 ingests the file it answers no other
 * queries; if the import fails before the new tables are complete, the old
 * ones are still in place.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { DATABASE_ID } from '../cloudflare.config'

interface ApiResponse<T> {
  success: boolean
  errors: unknown[]
  result: T
}

interface ImportStatus {
  success?: boolean
  status?: string
  error?: string
  messages?: string[]
  at_bookmark?: string
  upload_url?: string
  filename?: string
}

const { values } = parseArgs({ options: { dir: { type: 'string', default: '.data/d1' } } })

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
const token = process.env.CLOUDFLARE_API_TOKEN
if (!accountId || !token) {
  throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN')
}
if (/^0{8}-/.test(DATABASE_ID)) {
  throw new Error('cloudflare.config.ts still has the local stand-in database ID')
}

const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${DATABASE_ID}/import`

const call = async (body: Record<string, string>): Promise<ImportStatus> => {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
  const data = await response.json<ApiResponse<ImportStatus>>()
  if (!response.ok || !data.success) {
    throw new Error(
      `${body.action} failed (HTTP ${response.status}): ${JSON.stringify(data.errors)}`,
    )
  }
  return data.result
}

const parts = readdirSync(values.dir)
  .filter(name => name.endsWith('.sql'))
  .toSorted()
if (parts.length === 0) throw new Error(`No SQL in ${values.dir}; run: mise run db:build`)
const sql = Buffer.concat(parts.map(name => readFileSync(join(values.dir, name))))
const etag = new Bun.CryptoHasher('md5').update(sql).digest('hex')
console.log(`Importing ${parts.length} parts, ${(sql.byteLength / 1e6).toFixed(1)} MB`)

const init = await call({ action: 'init', etag })
if (!init.upload_url || !init.filename) throw new Error('init returned no upload URL')

const upload = await fetch(init.upload_url, { method: 'PUT', body: sql })
const uploaded = upload.headers.get('ETag')?.replaceAll('"', '')
if (!upload.ok || uploaded !== etag) {
  throw new Error(`Upload failed (HTTP ${upload.status}, ETag ${uploaded}, expected ${etag})`)
}

let status = await call({ action: 'ingest', etag, filename: init.filename })
let bookmark = status.at_bookmark ?? ''
while (status.status !== 'complete') {
  if (status.success === false || status.status === 'error') {
    throw new Error(`Import failed: ${status.error ?? JSON.stringify(status)}`)
  }
  console.log(status.status ?? 'waiting', ...(status.messages ?? []))
  // oxlint-disable-next-line no-await-in-loop -- polling is sequential by nature
  await Bun.sleep(2000)
  // oxlint-disable-next-line no-await-in-loop -- polling is sequential by nature
  status = await call({ action: 'poll', current_bookmark: bookmark })
  bookmark = status.at_bookmark ?? bookmark
  if (status.error === 'Not currently importing anything.') break
}
console.log('Import complete')
