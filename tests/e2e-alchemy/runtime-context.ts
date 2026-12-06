import * as RuntimeServices from '@alchemy.run/cloudflare-runtime/core/RuntimeServices'
import * as Credentials from '@distilled.cloud/cloudflare/Credentials'
import { NodeServices } from '@effect/platform-node'
import { Data, String, Predicate, Effect, Layer, ManagedRuntime } from 'effect'
import type { Context } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import type { Plugin } from 'vite-plus'

import { makeInlineApiLayer } from './inline-api.ts'

class PreviewIsolationError extends Data.TaggedError('PreviewIsolationError')<Readonly<{ message: string }>> {}

const openPreviewRuntime = async function openPreviewRuntime(): Promise<{
  context: Context.Context<RuntimeServices.RuntimeServices>
  lifecycle: Plugin
}> {
  // oxlint-disable-next-line node/no-process-env -- Read the storage directory passed by Playwright when preview starts.
  const directory = process.env.PROJEKTOR_E2E_STORAGE_DIRECTORY
  if (Predicate.isNullish(directory) || String.isEmpty(directory)) {
    throw new PreviewIsolationError({
      message:
        'Run previews through the E2E config so all three Workers use one isolated runtime and storage directory.',
    })
  }
  /*
   * Use the supported public runtime factory, not private Paths/services.
   * It includes the remote-binding layer, but credentials cannot resolve and
   * the node-side client only permits loopback transport for the dev registry.
   */
  const noCredentials = Layer.succeed(
    Credentials.Credentials,
    Effect.die(
      new PreviewIsolationError({ message: 'Cloudflare credentials are forbidden in the isolated E2E host.' }),
    ),
  )
  const localHttp = Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      return HttpClient.transform(http, (response, request) => {
        const url = new URL(request.url)
        return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
          ? response
          : Effect.die(
              new PreviewIsolationError({
                message: `Non-loopback HTTP is forbidden in the isolated E2E host: ${url.origin}`,
              }),
            )
      })
    }),
    // oxlint-disable-next-line rules/no-effect-provide -- Wrap the real preview transport before permitting only loopback requests.
  ).pipe(Layer.provide(FetchHttpClient.layer))
  const networkServices = Layer.merge(noCredentials, localHttp)
  const previewServices = Layer.merge(
    RuntimeServices.layerRuntime({
      api: { accountId: 'local-e2e-no-remote' },
      storage: { directory },
    }),
    makeInlineApiLayer(directory),
  ).pipe(
    // oxlint-disable-next-line rules/no-effect-provide -- The isolated preview runtime and artifact reader both need local Node services.
    Layer.provideMerge(NodeServices.layer),
    // oxlint-disable-next-line rules/no-effect-provide -- Prevent the local preview runtime from using remote HTTP or real Cloudflare credentials.
    Layer.provide(networkServices),
  )
  const runtime = ManagedRuntime.make(previewServices)
  try {
    return {
      context: await runtime.context(),
      lifecycle: {
        name: 'projektor-e2e-local-runtime-lifecycle',
        closePreviewServer: runtime.dispose,
      },
    }
  } catch (error) {
    await runtime.dispose()
    throw error
  }
}

/**
 * Only preview allocates runtime services. A build must remain offline and exit.
 *
 * @param {boolean | undefined} isPreview Whether the application is running in browser acceptance preview.
 * @returns {Promise<Awaited<ReturnType<typeof openPreviewRuntime>> | undefined>} The preview runtime services and lifecycle, or undefined during a build.
 */
export const makePreviewContext = async function makePreviewContext(
  isPreview: boolean | undefined,
): Promise<Awaited<ReturnType<typeof openPreviewRuntime>> | undefined> {
  return isPreview === true ? openPreviewRuntime() : undefined
}
