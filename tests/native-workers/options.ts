import { NodeServices } from '@effect/platform-node'
import { Data, Effect, FileSystem, Match, Path, Stream } from 'effect'
import type { PlatformError, Types } from 'effect'
import { ChildProcess } from 'effect/process'

import { FixtureInitialization } from '#tests/fixture-initialization.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { deployment } from '#worker-graph'

class NativeArtifactError extends Data.TaggedError('NativeArtifactError')<Readonly<{ message: string }>> {}

interface NativeCoreOptions {
  name: string
  modules: {
    type: NonNullable<ReturnType<typeof nativeCoreModuleType>>
    path: string
    contents: Uint8Array<ArrayBuffer>
  }[]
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

const BUILD_OUTPUT_LIMIT_BYTES = 16_777_216
const SUCCESS_EXIT_CODE = 0
// Native suites share one compiler and its successful artifact.
const artifactBuild = new FixtureInitialization<void>()

const captureBuildOutput = (
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  channel: 'stdout' | 'stderr',
  output: string[],
): Effect.Effect<void, NativeArtifactError | PlatformError.PlatformError> =>
  Effect.suspend(() => {
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
    return Stream.runFoldEffect(
      stream,
      () => BUILD_OUTPUT_LIMIT_BYTES,
      (remaining, chunk) => {
        const received = Math.min(remaining, chunk.byteLength)
        const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, received)
        output.push(decoder.decode(bytes, { stream: true }))
        return chunk.byteLength > remaining
          ? Effect.fail(new NativeArtifactError({ message: `${channel} exceeded ${BUILD_OUTPUT_LIMIT_BYTES} bytes` }))
          : Effect.succeed(remaining - received)
      },
    ).pipe(
      Effect.asVoid,
      Effect.ensuring(
        Effect.sync(() => {
          output.push(decoder.decode())
        }),
      ),
    )
  })

const buildCoreArtifact = Effect.scoped(
  Effect.gen(function* () {
    const paths = yield* Path.Path
    const child = yield* ChildProcess.make(
      'vp',
      ['build', '--config', paths.join(import.meta.dirname, 'core.vite.config.ts')],
      {
        cwd: paths.join(import.meta.dirname, '../../'),
        shell: false,
      },
    )
    const stdout: string[] = []
    const stderr: string[] = []
    yield* Effect.all(
      [
        child.exitStatus,
        captureBuildOutput(child.stdout, 'stdout', stdout),
        captureBuildOutput(child.stderr, 'stderr', stderr),
      ],
      { concurrency: 'unbounded' },
    ).pipe(
      Effect.flatMap(([status]) =>
        Match.value(status).pipe(
          Match.tagsExhaustive({
            Exited: ({ code }) =>
              code === SUCCESS_EXIT_CODE
                ? Effect.void
                : Effect.fail(new NativeArtifactError({ message: `exited with code ${code}` })),
            Signaled: ({ signal }) => Effect.fail(new NativeArtifactError({ message: `terminated by ${signal}` })),
          }),
        ),
      ),
      Effect.mapError(
        (error) =>
          new NativeArtifactError({
            message: `Native Core build ${error.message}\nstdout:\n${stdout.join('')}\nstderr:\n${stderr.join('')}`,
          }),
      ),
    )
  }),
)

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

const artifactPaths = (
  directory: string,
): Effect.Effect<string[], PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const entries = yield* fs.readDirectoryEntries(directory)
    const groups = yield* Effect.forEach(entries, ({ name, type }) => {
      const path = paths.join(directory, name)
      return type === 'Directory'
        ? artifactPaths(path)
        : Effect.succeed(type === 'File' && !name.endsWith('.map') ? [path] : [])
    })
    return groups.flat()
  })

const readCoreArtifact = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const buildDirectory = paths.join(import.meta.dirname, '.build/ssr/')
  const workerEntryPath = paths.join(buildDirectory, 'index.js')
  const files = yield* artifactPaths(buildDirectory)
  const modules = yield* Effect.forEach(
    files,
    (path) =>
      Effect.gen(function* () {
        const type = nativeCoreModuleType(paths.extname(path))
        if (!type) {
          return yield* new NativeArtifactError({ message: `Unsupported native Core build artifact: ${path}` })
        }
        return { type, path, contents: new Uint8Array(yield* fs.readFile(path)) }
      }),
    { concurrency: 'unbounded' },
  )
  const entry = modules.find((module) => module.path === workerEntryPath)
  if (!entry) {
    return yield* new NativeArtifactError({
      message: `The official native Core artifact is missing: ${workerEntryPath}`,
    })
  }
  return { modules: [entry, ...modules.filter((module) => module !== entry)], modulesRoot: buildDirectory }
})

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
  await artifactBuild.run(async () => runTestEffect(buildCoreArtifact.pipe(Effect.provide(NodeServices.layer))))
  const artifact = await runTestEffect(readCoreArtifact.pipe(Effect.provide(NodeServices.layer)))
  return {
    ...artifact,
    name: 'projektor-native-core',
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
