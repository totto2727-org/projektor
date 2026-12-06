import { Request as WorkerRequest } from '@alchemy.run/cloudflare/Workers'
import type { Context } from 'effect'
import { Effect, Struct } from 'effect'
import { HttpServerResponse } from 'effect/http'

import { corePlatformLayer } from '#contracts/runtime-platform.ts'
import type { CorePlatformServices } from '#contracts/runtime-platform.ts'

import { handleApiBinaryRequest } from './api/files.ts'
import { makeApiCoreHandlers } from './api/operations.ts'
import type { CoreShape } from './contract.ts'
import { coreEnvironment } from './environment.ts'
import type { CoreEnvironmentSource } from './environment.ts'
import { handleCoreFileRequest } from './files.ts'
import { handleSharedLogoRequest } from './shared-logo.ts'
import { makeWebCoreHandlers } from './web/operations.ts'

type PlatformBound<A, E, R> = Effect.Effect<A, E, Exclude<R, CorePlatformServices>>

interface BindPlatform extends Struct.Lambda {
  <Args extends unknown[], A, E, R>(
    handler: (...args: Args) => Effect.Effect<A, E, R>,
  ): (...args: Args) => PlatformBound<A, E, R>
  '~lambda.out': this['~lambda.in'] extends (...args: infer Args) => Effect.Effect<infer A, infer E, infer R>
    ? (...args: Args) => PlatformBound<A, E, R>
    : never
}

const providePlatform = <A, E, R>(
  platform: Context.Context<CorePlatformServices>,
  effect: Effect.Effect<A, E, R>,
): PlatformBound<A, E, R> =>
  // oxlint-disable-next-line rules/no-effect-provide -- Reuse the Worker-owned platform while leaving request bindings to each invocation.
  Effect.provideContext(effect, platform)

/**
 * Build Core handlers that resolve the environment for each invocation.
 *
 * @param {CoreEnvironmentSource} environment Effect that provides the Core bindings.
 * @returns {Effect.Effect<CoreShape>} An effect that creates the named handlers and the binary fetch handler.
 */
export const makeCoreHandlersWithEnvironment = (environment: CoreEnvironmentSource): Effect.Effect<CoreShape> =>
  Effect.context<CorePlatformServices>().pipe(
    Effect.map((platform) => {
      const operations = {
        ...makeApiCoreHandlers(environment),
        ...makeWebCoreHandlers(environment),
      }
      const bind = Struct.lambda<BindPlatform>(
        (handler) =>
          (...args) =>
            providePlatform(platform, handler(...args)),
      )
      return {
        ...Struct.map(operations, bind),
        fetch: providePlatform(
          platform,
          Effect.gen(function* () {
            const env = yield* environment
            const request = yield* WorkerRequest
            const response =
              (yield* handleApiBinaryRequest(request, env)) ??
              (yield* Effect.promise(async () => handleSharedLogoRequest(request, env))) ??
              (yield* handleCoreFileRequest(request, env))
            return HttpServerResponse.fromWeb(response)
          }),
        ),
      } satisfies CoreShape
    }),
    // oxlint-disable-next-line rules/no-effect-provide -- Build the platform once when the Core Worker composes its handlers.
    Effect.provide(corePlatformLayer),
  )

export const makeCoreHandlers = makeCoreHandlersWithEnvironment(coreEnvironment)
