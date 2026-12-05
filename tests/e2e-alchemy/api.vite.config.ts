import cloudflare from '@alchemy.run/cloudflare-runtime/vite'
import { Data } from 'effect'
import { defineConfig } from 'vite-plus'

import { deployment } from '#worker-graph'

import { apiWorkerOptions } from './api-host.ts'
import { productionEntrypointAlias } from './production-entrypoints.ts'

class ApiPreviewConfigurationError extends Data.TaggedError('ApiPreviewConfigurationError')<
  Readonly<{ message: string }>
> {}

/* Build the unchanged API adapter with the official host. Preview is owned by
 * the single frontend runtime, whose public extension adds the API service. */
// oxlint-disable-next-line import/no-default-export -- Vite loads the API build configuration from the default export.
export default defineConfig((environment) => {
  if (environment.isPreview === true) {
    throw new ApiPreviewConfigurationError({
      message: 'The API artifact must run inside the single E2E frontend preview, not a second SQLite host.',
    })
  }
  return {
    root: import.meta.dirname,
    publicDir: false,
    resolve: {
      alias: productionEntrypointAlias('api'),
    },
    plugins: [
      cloudflare({
        main: './api.worker.ts',
        compatibilityDate: deployment.api.compatibility.date,
        compatibilityFlags: deployment.api.compatibility.flags,
        worker: apiWorkerOptions,
      }),
    ],
  }
})
