import { Request as WorkerRequest } from '@alchemy.run/cloudflare/Workers'
import type { Types } from 'effect'
import { Effect } from 'effect'
import { HttpServerResponse } from 'effect/http'

import { handleApiBinaryRequest } from './api/files.ts'
import { makeApiCoreHandlers } from './api/operations.ts'
import type { CoreShape } from './contract.ts'
import { coreEnvironment } from './environment.ts'
import type { CoreEnvironmentSource } from './environment.ts'
import { handleCoreFileRequest } from './files.ts'
import { handleSharedLogoRequest } from './shared-logo.ts'
import { makeWebCoreHandlers } from './web/operations.ts'

type InvocationServices = Effect.Services<CoreEnvironmentSource>
type HandlerGroups = ReturnType<typeof makeApiCoreHandlers<InvocationServices>> &
  ReturnType<typeof makeWebCoreHandlers<InvocationServices>> & {
    fetch: Effect.Effect<HttpServerResponse.HttpServerResponse, never, InvocationServices | WorkerRequest>
  }

/**
 * Build Core handlers that resolve the environment for each invocation.
 *
 * @param {CoreEnvironmentSource} environment Effect that provides the Core bindings.
 * @returns {Effect.Effect<CoreShape>} An effect that creates the named handlers and the binary fetch handler.
 */
export const makeCoreHandlersWithEnvironment = (
  environment: CoreEnvironmentSource,
): Effect.Effect<Types.Simplify<HandlerGroups>> =>
  Effect.sync(
    () =>
      ({
        ...makeApiCoreHandlers(environment),
        ...makeWebCoreHandlers(environment),
        fetch: Effect.gen(function* () {
          const env = yield* environment
          const request = yield* WorkerRequest
          const response = yield* Effect.promise(
            async () =>
              (await handleApiBinaryRequest(request, env)) ??
              (await handleSharedLogoRequest(request, env)) ??
              (await handleCoreFileRequest(request, env)),
          )
          return HttpServerResponse.fromWeb(response)
        }),
      }) satisfies CoreShape,
  )

export const makeCoreHandlers = makeCoreHandlersWithEnvironment(coreEnvironment)
