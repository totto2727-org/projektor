// oxlint-disable-next-line rules/no-node-imports -- Each backend reads modules sequentially, decoding by extension, before the host creates Durable Object storage.
import { mkdir, readdir, readFile } from 'node:fs/promises'
// oxlint-disable-next-line rules/no-node-imports -- Workerd identifies its entry and imports by slash-separated names relative to each backend’s build directory.
import nodePath from 'node:path'

import * as Plugin from '@alchemy.run/cloudflare-runtime/core/Plugin'
import * as PluginContext from '@alchemy.run/cloudflare-runtime/core/PluginContext'
import type * as RuntimeServices from '@alchemy.run/cloudflare-runtime/core/RuntimeServices'
import type * as WorkerdConfig from '@alchemy.run/cloudflare-runtime/core/workerd/Config'
import { Data, Iterable, Predicate, Effect, Layer } from 'effect'

import { deployment } from '#worker-graph'

import { apiWorkerOptions, coreServiceBinding, coreWorkerOptions, fixtureServices } from './api-host.ts'

const apiStorage = 'projektor-e2e-api-do-storage'
const InlineWorkerGraphError = Data.TaggedError('InlineWorkerGraphError')<Readonly<{ message: string }>>

const loopbackNetwork = 'projektor-e2e-loopback-only'
const MISSING_WORKER_MODULE_INDEX = -1

/** Public runtime extension hosts both actual backend artifacts in the frontend workerd. */
export class InlineApi extends Plugin.Service<
  InlineApi,
  Readonly<{ bind: PluginContext.BindingHook<RuntimeServices.BindingServices> }>
>()('cloudflare-runtime/plugin/ProjektorInlineApi') {}

const { use: bindPlugin } = Plugin
export const inlineCoreBinding = bindPlugin(InlineApi, (plugin) => plugin.api.bind)

/**
 * Read official build artifacts unchanged. Entry module must be first for workerd.
 *
 * @param {string} directory - The Worker build directory.
 * @param {string} entryName - The name of the entry module relative to the build directory.
 * @returns {Promise<WorkerdConfig.Worker_Module[]>} The workerd modules with the entry module first.
 */
const readWorkerModules = async function readWorkerModules(
  directory: string,
  entryName: string,
): Promise<WorkerdConfig.Worker_Module[]> {
  const files = await readdir(directory, { recursive: true, withFileTypes: true })
  const artifacts = files.filter((file) => file.isFile() && nodePath.extname(file.name) !== '.map')
  const modules = await Array.fromAsync(artifacts, async (entry): Promise<WorkerdConfig.Worker_Module> => {
    const file = nodePath.join(entry.parentPath, entry.name)
    const name = nodePath.relative(directory, file).replaceAll('\\', '/')
    const extension = nodePath.extname(file)
    if (extension === '.js' || extension === '.mjs') {
      return { name, esModule: await readFile(file, 'utf8') }
    }
    if (extension === '.cjs') {
      return { name, commonJsModule: await readFile(file, 'utf8') }
    }
    if (extension === '.json') {
      return { name, json: await readFile(file, 'utf8') }
    }
    if (extension === '.wasm') {
      return { name, wasm: await readFile(file) }
    }
    if (['.txt', '.html', '.css'].includes(extension)) {
      return { name, text: await readFile(file, 'utf8') }
    }
    throw new InlineWorkerGraphError({ message: `Unsupported official Worker build module: ${name}` })
  })
  const index = modules.findIndex((module) => module.name === entryName)
  if (index === MISSING_WORKER_MODULE_INDEX) {
    throw new InlineWorkerGraphError({ message: `Build the official Worker artifact before previewing: ${entryName}` })
  }
  const ENTRY_MODULE_COUNT = 1
  return [...modules.splice(index, ENTRY_MODULE_COUNT), ...modules]
}

export const makeInlineApiLayer = async function makeInlineApiLayer(
  directory: string,
): Promise<Layer.Layer<InlineApi>> {
  const [apiModules, coreModules] = await Promise.all([
    readWorkerModules(nodePath.join(import.meta.dirname, 'dist/ssr/'), 'api.worker.js'),
    readWorkerModules(nodePath.join(import.meta.dirname, 'core-dist/ssr/'), 'core.worker.js'),
  ])
  const doDirectory = nodePath.join(directory, 'api-do')
  await mkdir(doDirectory, { recursive: true })
  const bindings: { api?: WorkerdConfig.Worker_Binding[]; core?: WorkerdConfig.Worker_Binding[] } = {}
  return Layer.succeed(
    InlineApi,
    InlineApi.of({
      api: {
        bind: Effect.gen(function* () {
          const context = yield* PluginContext.PluginContext
          // Resolve native storage hooks only for Core, in this runtime's plugin map.
          bindings.core = yield* Effect.all(coreWorkerOptions.bindings)
          bindings.api = yield* Effect.all(apiWorkerOptions.bindings).pipe(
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
          Iterable.forEach(bindings.api, (binding) => {
            if (Predicate.isNotNullish(binding.name) && ['DB', 'KV', 'R2'].includes(binding.name)) {
              throw new InlineWorkerGraphError({
                message: `Public API fixture unexpectedly received storage: ${binding.name}`,
              })
            }
          })
          return yield* coreServiceBinding
        }),
      },
      defer: Effect.sync((): Plugin.PluginConfig => {
        if (!bindings.api || !bindings.core) {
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
