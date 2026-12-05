// oxlint-disable-next-line rules/no-node-imports -- The Core migration reader needs an explicit OS directory path so a missing directory rejects with ENOENT.
import { fileURLToPath } from 'node:url'

import cloudflare from '@alchemy.run/cloudflare-runtime/vite'
import { readD1Migrations } from '@cloudflare/vitest-plugin'
import { Data } from 'effect'
import { defineConfig } from 'vite-plus'
import type { UserConfig } from 'vite-plus'

import { sha256Hex } from '#contracts/sha256.ts'
import { deployment } from '#worker-graph'

import { coreWorkerOptions } from './api-host.ts'
import { productionEntrypointAlias } from './production-entrypoints.ts'

/**
 * Compile official-parser migration records into the acceptance-only Core artifact.
 *
 * @param {string} main - The path to the Core fixture entry module.
 * @param {string} outDir - The output directory for the Core fixture build.
 * @returns {Promise<UserConfig>} The Vite configuration for the Core fixture build.
 */
export const makeCoreFixtureConfig = async function makeCoreFixtureConfig(
  main: string,
  outDir: string,
): Promise<UserConfig> {
  const migrationsResult = await readD1Migrations(fileURLToPath(new URL('../../migrations/', import.meta.url)))
  const migrations = await Promise.all(
    migrationsResult.map(async ({ name, queries }) => ({
      name,
      queries,
      hash: await sha256Hex(JSON.stringify(queries)),
    })),
  )
  return {
    root: import.meta.dirname,
    publicDir: false,
    resolve: {
      alias: productionEntrypointAlias('core'),
    },
    plugins: [
      {
        name: 'projektor-e2e-core-fixture-migrations',
        resolveId: (id) => (id === 'virtual:fixture-migrations' ? '\0virtual:fixture-migrations' : undefined),
        load: (id) =>
          id === '\0virtual:fixture-migrations' ? `export default ${JSON.stringify(migrations)}` : undefined,
      },
      cloudflare({
        main,
        compatibilityDate: deployment.core.compatibility.date,
        compatibilityFlags: deployment.core.compatibility.flags,
        worker: coreWorkerOptions,
      }),
    ],
    build: { emptyOutDir: true, outDir },
  }
}

class CorePreviewConfigurationError extends Data.TaggedError('CorePreviewConfigurationError')<
  Readonly<{ message: string }>
> {}

// oxlint-disable-next-line import/no-default-export -- Vite loads the Core build configuration from the default export.
export default defineConfig(async (environment) => {
  if (environment.isPreview === true) {
    throw new CorePreviewConfigurationError({
      message: 'Core runs only inside the single three-Worker acceptance preview.',
    })
  }
  return makeCoreFixtureConfig('./core.worker.ts', 'core-dist')
})
