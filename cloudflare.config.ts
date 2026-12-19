import { bindings, defineConfig } from 'cf/config'

export const DATABASE_ID = '2458db64-3d91-4a06-9152-b7bc840c7b8f'

export default defineConfig({
  worker: {
    name: 'drdb',
    compatibilityDate: '2026-12-01',
    env: {
      DB: bindings.d1({ id: DATABASE_ID, name: 'drdb' }),
      // Counts each client's searches (src/server/search-limit.ts), at the
      // rate that SEARCH_RATE (src/server/constants.ts) tells a refused
      // client. A test holds the two together: with constants.ts imported
      // here, the dev server fails to load it for the Worker and does not
      // start. The namespace is a number of our choosing: rate limiters of
      // the account that have the same one share their counts.
      SEARCH_LIMITER: bindings.rateLimit({
        namespace: '7601',
        simple: { limit: 30, period: 60 },
      }),
    },
    placement: { mode: 'smart' },
    observability: { enabled: true },
    workersDev: false,
    previewUrls: false,
  },
})
