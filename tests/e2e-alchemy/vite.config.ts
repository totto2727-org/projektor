// oxlint-disable-next-line rules/no-node-imports -- Vite requires the frontend root as a native filesystem path.
import { fileURLToPath } from 'node:url'

import cloudflare from '@alchemy.run/cloudflare-runtime/vite'
import { defineConfig } from 'vite-plus'

import applicationConfig from '#vite-config'
import { deployment } from '#worker-graph'

import { applicationTextBindings, foreignRateLimiterBinding } from './api-host.ts'
import { inlineCoreBinding } from './inline-api.ts'
import { makePreviewContext } from './runtime-context.ts'

// The official test-only host wraps the application's own Effront plugins.
// Web and API use native bindings to the same private Core artifact.
// Both adapters lack business storage. Only API retains the official OAuth protocol KV.
// oxlint-disable-next-line import/no-default-export -- Vite loads the frontend build configuration from the default export.
export default defineConfig(async (environment) => {
  const preview = await makePreviewContext(environment.isPreview)
  const application = applicationConfig
  return {
    ...application,
    root: fileURLToPath(new URL('../../', import.meta.url)),
    plugins: [
      preview?.lifecycle,
      application.plugins,
      cloudflare({
        context: preview?.context,
        compatibilityDate: deployment.frontend.compatibility.date,
        compatibilityFlags: deployment.frontend.compatibility.flags,
        viteEnvironments: { entry: 'rsc', children: ['ssr'] },
        worker: {
          name: 'projektor-e2e-frontend',
          bindings: [...applicationTextBindings, inlineCoreBinding, foreignRateLimiterBinding],
        },
      }),
    ],
  }
})
