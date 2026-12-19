import cloudflare from '@astrojs/cloudflare'
import { defineConfig } from 'astro/config'

export default defineConfig({
  site: 'https://drdb.egpl.dev',
  // Every page reads D1 per request; nothing is prerendered
  output: 'server',
  // Images are hotlinked from DLsite as-is; no Cloudflare Images binding
  adapter: cloudflare({ imageService: 'passthrough' }),
  // No sessions: without this the adapter provisions a KV namespace for them
  session: false,
})
