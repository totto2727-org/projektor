import { local as localAssets } from '@alchemy.run/cloudflare-runtime/core/bindings/assets/Assets'
import cloudflare from '@alchemy.run/cloudflare-runtime/vite'
import { defineConfig } from 'vite-plus'

import applicationConfig from '#vite-config'
import { deployment, frontendAssets } from '#worker-graph'

import { applicationTextBindings, foreignRateLimiterBinding } from './api-host.ts'
import { hostPaths, repositoryRoot } from './host-paths.ts'
import { inlineCoreBinding } from './inline-api.ts'
import { makePreviewContext } from './runtime-context.ts'

const { frontend } = deployment
const clientDirectory = hostPaths.join(import.meta.dirname, 'dist/client')

// The official test-only host uses the exact native Worker and client entrypoints from deployment.
// Web and API use native bindings to the same private Core artifact.
// Both adapters lack business storage. Only API retains the official OAuth protocol KV.
// oxlint-disable-next-line import/no-default-export -- Vite loads the frontend build configuration from the default export.
export default defineConfig(async (environment) => {
  const preview = await makePreviewContext(environment.isPreview)
  return {
    ...applicationConfig,
    root: repositoryRoot,
    environments: {
      client: { build: { outDir: clientDirectory } },
      [frontend.viteEnvironment]: { build: { outDir: hostPaths.join(import.meta.dirname, 'dist/worker') } },
    },
    plugins: [
      preview?.lifecycle,
      applicationConfig.plugins,
      cloudflare({
        context: preview?.context,
        main: frontend.main,
        compatibilityDate: frontend.compatibility.date,
        compatibilityFlags: frontend.compatibility.flags,
        viteEnvironments: { entry: frontend.viteEnvironment },
        worker: {
          name: 'projektor-e2e-frontend',
          assets: { ...frontendAssets, directory: clientDirectory },
          bindings: [...applicationTextBindings, inlineCoreBinding, foreignRateLimiterBinding, localAssets('ASSETS')],
        },
      }),
    ],
  }
})
