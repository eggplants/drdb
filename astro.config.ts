import cloudflare from '@astrojs/cloudflare'
import { AstroPWAIntegration } from '@vite-pwa/astro'
import { defineConfig } from 'astro/config'

export default defineConfig({
  site: 'https://drdb.egpl.dev',
  output: 'server',
  adapter: cloudflare({ imageService: 'passthrough' }),
  session: false,
  build: { client: '../.cloudflare/output/v1/workers/default/assets/' },
  integrations: [AstroPWAIntegration()],
})
