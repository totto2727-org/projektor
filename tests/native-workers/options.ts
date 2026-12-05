// oxlint-disable-next-line rules/no-node-imports -- Run vp without a shell, in the repository working directory, with explicit arguments and a 16 MiB output limit.
import { execFile } from 'node:child_process'
// oxlint-disable-next-line rules/no-node-imports -- After the native build, read the selected files in parallel and pass their original Buffers to the Worker fixture.
import { readdir, readFile } from 'node:fs/promises'
// oxlint-disable-next-line rules/no-node-imports -- The native Worker fixture needs an absolute path for each module and the build directory as its modulesRoot.
import nodePath from 'node:path'
// oxlint-disable-next-line rules/no-node-imports -- execFile’s custom promisifier preserves the exit code, stdout and stderr on rejected builds.
import { promisify } from 'node:util'

import { Data } from 'effect'
import type { Types } from 'effect'

import { FixtureInitialization } from '#tests/fixture-initialization.ts'
import { deployment } from '#worker-graph'

class NativeArtifactError extends Data.TaggedError('NativeArtifactError')<Readonly<{ message: string }>> {}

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
const BUILD_OUTPUT_LIMIT_BYTES = 16_777_216
const buildDirectory = nodePath.join(import.meta.dirname, '.build/ssr/')
const workerEntryPath = nodePath.join(buildDirectory, 'index.js')
// Native suites share one compiler and its successful artifact.
const artifactBuild = new FixtureInitialization<void>()

const buildCoreArtifact = async (): Promise<void> => {
  await execute('vp', ['build', '--config', nodePath.join(import.meta.dirname, 'core.vite.config.ts')], {
    cwd: nodePath.join(import.meta.dirname, '../../'),
    maxBuffer: BUILD_OUTPUT_LIMIT_BYTES,
  })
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
    throw new NativeArtifactError({ message: 'The native API runner must be initialized before its Core service.' })
  }
  await artifactBuild.run(buildCoreArtifact)
  const entries = await readdir(buildDirectory, { recursive: true, withFileTypes: true })
  const modules = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && !entry.name.endsWith('.map'))
      .map(async (entry) => {
        const path = nodePath.join(entry.parentPath, entry.name)
        const extension = nodePath.extname(path)
        const type = nativeCoreModuleType(extension)
        if (!type) {
          throw new NativeArtifactError({ message: `Unsupported native Core build artifact: ${path}` })
        }
        return { type, path, contents: await readFile(path) }
      }),
  )
  const entry = modules.find((module) => module.path === workerEntryPath)
  if (!entry) {
    throw new NativeArtifactError({ message: `The official native Core artifact is missing: ${workerEntryPath}` })
  }
  return {
    name: 'projektor-native-core',
    modules: [entry, ...modules.filter((module) => module !== entry)],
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
