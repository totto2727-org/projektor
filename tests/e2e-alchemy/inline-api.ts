import * as Plugin from '@alchemy.run/cloudflare-runtime/core/Plugin'
import * as PluginContext from '@alchemy.run/cloudflare-runtime/core/PluginContext'
import type * as RuntimeServices from '@alchemy.run/cloudflare-runtime/core/RuntimeServices'
import type * as WorkerdConfig from '@alchemy.run/cloudflare-runtime/core/workerd/Config'
import { NodeFileSystem, NodePath } from '@effect/platform-node'
import { Array, Data, Iterable, Predicate, Effect, FileSystem, Layer, MutableRef, Path, PlatformError } from 'effect'

import { deployment } from '#worker-graph'

import { apiWorkerOptions, coreServiceBinding, coreWorkerOptions, fixtureServices } from './api-host.ts'

const apiStorage = 'projektor-e2e-api-do-storage'
const InlineWorkerGraphError = Data.TaggedError('InlineWorkerGraphError')<Readonly<{ message: string }>>

const loopbackNetwork = 'projektor-e2e-loopback-only'
const MISSING_WORKER_MODULE_INDEX = -1
const workerModuleText = new TextDecoder('utf-8', { ignoreBOM: true })
const artifactFileServices = Layer.merge(NodeFileSystem.layer, NodePath.layer)

/** Public runtime extension hosts both actual backend artifacts in the frontend workerd. */
export class InlineApi extends Plugin.Service<
  InlineApi,
  Readonly<{ bind: PluginContext.BindingHook<RuntimeServices.BindingServices> }>
>()('cloudflare-runtime/plugin/ProjektorInlineApi') {}

const { use: bindPlugin } = Plugin
export const inlineCoreBinding = bindPlugin(InlineApi, (plugin) => plugin.api.bind)

const listWorkerFiles = Effect.fn('listWorkerFiles')(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const stack = [{ parent: directory, entries: yield* fs.readDirectoryEntries(directory) }]
  const files: string[] = []
  while (Array.isArrayNonEmpty(stack)) {
    const { parent, entries } = Array.lastNonEmpty(stack)
    stack.pop()
    // Match Node's recursive Dirent listing: read siblings in listing order, then visit child listings last-in-first-out.
    yield* Effect.forEach(
      entries,
      Effect.fn('visitWorkerDirectoryEntry')(function* ({ name, type }: FileSystem.DirectoryEntry) {
        const path = paths.join(parent, name)
        if (type === 'Directory') {
          stack.push({ parent: path, entries: yield* fs.readDirectoryEntries(path) })
        } else if (type === 'File' && paths.extname(name) !== '.map') {
          files.push(path)
        }
      }),
      { discard: true },
    )
  }
  return files
})

const readWorkerModule = Effect.fn('readWorkerModule')(function* (
  directory: string,
  file: string,
): Effect.fn.Return<
  WorkerdConfig.Worker_Module,
  PlatformError.PlatformError | InstanceType<typeof InlineWorkerGraphError>,
  FileSystem.FileSystem | Path.Path
> {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const name = paths.relative(directory, file).replaceAll('\\', '/')
  const extension = paths.extname(file)
  const readBytes = fs.readFile(file)
  const readText = Effect.map(readBytes, (bytes) => workerModuleText.decode(bytes))
  if (extension === '.js' || extension === '.mjs') {
    return { name, esModule: yield* readText }
  }
  if (extension === '.cjs') {
    return { name, commonJsModule: yield* readText }
  }
  if (extension === '.json') {
    return { name, json: yield* readText }
  }
  if (extension === '.wasm') {
    return { name, wasm: yield* readBytes }
  }
  if (['.txt', '.html', '.css'].includes(extension)) {
    return { name, text: yield* readText }
  }
  return yield* new InlineWorkerGraphError({ message: `Unsupported official Worker build module: ${name}` })
})

const readWorkerModules = Effect.fn('readWorkerModules')(function* (directory: string, entryName: string) {
  const artifacts = yield* listWorkerFiles(directory)
  const modules = yield* Effect.forEach(artifacts, (path) => readWorkerModule(directory, path))
  const index = modules.findIndex((module) => module.name === entryName)
  if (index === MISSING_WORKER_MODULE_INDEX) {
    return yield* new InlineWorkerGraphError({
      message: `Build the official Worker artifact before previewing: ${entryName}`,
    })
  }
  // Workerd requires the entry module first.
  const ENTRY_MODULE_COUNT = 1
  return [...modules.splice(index, ENTRY_MODULE_COUNT), ...modules]
})

const loadArtifacts = Effect.fn('loadArtifacts')(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const [apiModules, coreModules] = yield* Effect.all(
    [
      readWorkerModules(paths.join(import.meta.dirname, 'dist/ssr/'), 'index.js'),
      readWorkerModules(paths.join(import.meta.dirname, 'core-dist/ssr/'), 'index.js'),
    ],
    { concurrency: 'unbounded' },
  )
  const doDirectory = paths.join(directory, 'api-do')
  yield* fs.makeDirectory(doDirectory, { recursive: true })
  return [apiModules, coreModules, doDirectory] as const
})

export const makeInlineApiLayer = async function makeInlineApiLayer(
  directory: string,
): Promise<Layer.Layer<InlineApi>> {
  // oxlint-disable-next-line rules/no-effect-runtime-run -- The Vite preview host awaits the Worker modules and storage directory before constructing its runtime layer.
  const [apiModules, coreModules, doDirectory] = await Effect.runPromise(
    loadArtifacts(directory).pipe(
      Effect.provide(artifactFileServices),
      Effect.mapError((error) => (PlatformError.isPlatformError(error) ? (error.cause ?? error) : error)),
    ),
  )
  const resolvedBindings = MutableRef.make<
    { api: WorkerdConfig.Worker_Binding[]; core: WorkerdConfig.Worker_Binding[] } | undefined
  >(undefined)
  return Layer.succeed(
    InlineApi,
    InlineApi.of({
      api: {
        bind: Effect.gen(function* () {
          const context = yield* PluginContext.PluginContext
          // Resolve native storage hooks only for Core, in this runtime's plugin map.
          const core = yield* Effect.all(coreWorkerOptions.bindings)
          const api = yield* Effect.all(apiWorkerOptions.bindings).pipe(
            Effect.provideService(PluginContext.PluginContext, {
              ...context,
              worker: {
                ...apiWorkerOptions,
                compatibilityDate: deployment.api.compatibility.date,
                compatibilityFlags: deployment.api.compatibility.flags,
                modules: [],
              },
            }),
          )
          Iterable.forEach(api, (binding) => {
            if (Predicate.isNotNullish(binding.name) && ['DB', 'KV', 'R2'].includes(binding.name)) {
              throw new InlineWorkerGraphError({
                message: `Public API fixture unexpectedly received storage: ${binding.name}`,
              })
            }
          })
          MutableRef.set(resolvedBindings, { api, core })
          return yield* coreServiceBinding
        }),
      },
      defer: Effect.sync((): Plugin.PluginConfig => {
        const bindings = MutableRef.get(resolvedBindings)
        if (Predicate.isNullish(bindings)) {
          throw new InlineWorkerGraphError({ message: 'The native three-Worker graph was not initialized.' })
        }
        return {
          userWorker: { globalOutbound: { name: loopbackNetwork } },
          services: [
            { name: loopbackNetwork, network: { allow: ['127.0.0.1/32', '::1/128'] } },
            { name: apiStorage, disk: { path: doDirectory, writable: true } },
            {
              name: fixtureServices.core,
              worker: {
                modules: coreModules,
                compatibilityDate: deployment.core.compatibility.date,
                compatibilityFlags: deployment.core.compatibility.flags,
                bindings: bindings.core,
                globalOutbound: { name: loopbackNetwork },
              },
            },
            {
              name: fixtureServices.api,
              worker: {
                modules: apiModules,
                compatibilityDate: deployment.api.compatibility.date,
                compatibilityFlags: deployment.api.compatibility.flags,
                bindings: bindings.api,
                globalOutbound: { name: loopbackNetwork },
                durableObjectStorage: { localDisk: apiStorage },
                durableObjectNamespaces: apiWorkerOptions.durableObjectNamespaces.map((namespace) => ({
                  className: namespace.className,
                  enableSql: namespace.sql,
                  uniqueKey: `projektor-e2e-api-${namespace.className}`,
                })),
              },
            },
          ],
          // Only API has a fixture socket. Core has no public or loopback HTTP listener.
          sockets: [
            {
              name: 'projektor-e2e-api-fixture',
              address: '127.0.0.1:4392',
              service: { name: fixtureServices.api },
              http: {},
            },
          ],
        }
      }),
    }),
  )
}
