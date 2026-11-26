import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import nodePath from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import type { Types } from 'effect'

import { deployment } from '#worker-graph'

interface NativeCoreOptions {
  name: string
  modules: { type: NonNullable<ReturnType<typeof nativeCoreModuleType>>; path: string; contents: Buffer<ArrayBuffer> }[]
  modulesRoot: string
  compatibilityDate: typeof deployment.core.compatibility.date
  compatibilityFlags: (typeof deployment.core.compatibility.flags)[number][]
  d1Databases: { DB: string }
  kvNamespaces: { KV: string; OAUTH_KV: string }
  r2Buckets: { R2: string }
  durableObjects: Record<'RATE_LIMITER' | 'WORKSPACE_HUB', { className: string; scriptName: string }>
  bindings: Record<
    | 'ENVIRONMENT'
    | 'CF_ACCESS_TEAM_DOMAIN'
    | 'CF_ACCESS_AUDIENCE'
    | 'DEV_USER_EMAIL'
    | 'BOOTSTRAP_SECRET'
    | 'ALCHEMY_STACK_NAME'
    | 'ALCHEMY_STAGE',
    string
  >
}

// oxlint-disable-next-line typescript/strict-void-return -- Node uses execFile’s custom promisifier to retain the child process, exit code, stdout and stderr.
const execute = promisify(execFile)
const buildDirectory = fileURLToPath(new URL('.build/ssr/', import.meta.url))
let building: Promise<void> | undefined

const buildCoreArtifact = async (): Promise<void> => {
  await execute('vp', ['build', '--config', fileURLToPath(new URL('core.vite.config.ts', import.meta.url))], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    maxBuffer: 16 * 1024 * 1024,
  })
}

const prepareCoreArtifact = async function prepareCoreArtifact(): Promise<void> {
  // Parallel native suites share one compilation, never concurrent output writers.
  building ??= buildCoreArtifact()
  const attempt = building
  try {
    await attempt
  } catch (error) {
    if (building === attempt) {
      building = undefined
    }
    throw error
  }
}

const nativeCoreModuleType = function nativeCoreModuleType(
  extension: string,
): 'ESModule' | 'CommonJS' | 'CompiledWasm' | 'Text' | undefined {
  switch (extension) {
    case '.js':
    case '.mjs': {
      return 'ESModule'
    }
    case '.cjs': {
      return 'CommonJS'
    }
    case '.wasm': {
      return 'CompiledWasm'
    }
    case '.json':
    case '.txt': {
      return 'Text'
    }
    default: {
      return undefined
    }
  }
}

/**
 * Compile the same official native Core bridge used by production and browser acceptance.
 *
 * @param {string} runnerName The initialized native API runner that hosts the Durable Object classes.
 * @returns {ReturnType<typeof nativeCoreWorker>} The native Core fixture options, including its compiled modules and storage bindings.
 */
export const nativeCoreWorker = async function nativeCoreWorker(
  runnerName: string,
): Promise<Types.Simplify<NativeCoreOptions>> {
  if (!runnerName) {
    throw new Error('The native API runner must be initialized before its Core service.')
  }
  await prepareCoreArtifact()
  const entries = await readdir(buildDirectory, { recursive: true, withFileTypes: true })
  const modules = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && !entry.name.endsWith('.map'))
      .map(async (entry) => {
        const path = nodePath.join(entry.parentPath, entry.name)
        const extension = nodePath.extname(path)
        const type = nativeCoreModuleType(extension)
        if (!type) {
          throw new Error(`Unsupported native Core build artifact: ${path}`)
        }
        return { type, path, contents: await readFile(path) }
      }),
  )
  modules.sort(
    (left, right) => Number(right.path.endsWith('/core.worker.js')) - Number(left.path.endsWith('/core.worker.js')),
  )
  if (!modules[0]?.path.endsWith('/core.worker.js')) {
    throw new Error('The official native Core artifact is missing.')
  }
  return {
    name: 'projektor-native-core',
    modules,
    modulesRoot: buildDirectory,
    compatibilityDate: deployment.core.compatibility.date,
    compatibilityFlags: [...deployment.core.compatibility.flags],
    d1Databases: { DB: 'projektor-native-db' },
    kvNamespaces: { KV: 'projektor-native-kv', OAUTH_KV: 'projektor-native-oauth' },
    r2Buckets: { R2: 'projektor-native-r2' },
    // Exercise the optional hub against its actual exported class in native tests.
    // This local fixture registration does not bind or migrate it in production.
    durableObjects: {
      RATE_LIMITER: { className: 'RateLimiter', scriptName: runnerName },
      WORKSPACE_HUB: { className: 'WorkspaceHub', scriptName: runnerName },
    },
    bindings: {
      ENVIRONMENT: 'development',
      CF_ACCESS_TEAM_DOMAIN: '',
      CF_ACCESS_AUDIENCE: '',
      DEV_USER_EMAIL: '',
      BOOTSTRAP_SECRET: 'test-bootstrap-secret-do-not-use-in-production',
      ALCHEMY_STACK_NAME: 'projektor-e2e',
      ALCHEMY_STAGE: 'test',
    },
  }
}
