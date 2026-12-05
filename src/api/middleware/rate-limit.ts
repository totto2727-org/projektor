import { Effect, Option, Schema } from 'effect'
import { HttpServerResponse } from 'effect/http'
import { decodeCoreReply, makeCoreClient } from 'projektor/core-client'
import type { CorePublicError } from 'projektor/core-client'

import { ApiRequest } from '#api/http/request.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { HTTP_TOO_MANY_REQUESTS } from '#contracts/http-status.ts'
import { RateLimitResult, rateLimitTestPolicy } from '#contracts/request-rate-limit.ts'
import type { ApiEnv } from '#types'

export { LIMITER_TIMEOUT_MS, rateLimiterObjectName } from '#contracts/request-rate-limit.ts'

/**
 * Auth failures share the same Core-owned counter backend as normal requests.
 *
 * @param {ApiEnv} env The API bindings and optional test policy.
 * @param {string} key The counter key for the request category.
 * @param {number} windowSecs The fixed window length in seconds.
 * @returns {Effect.Effect<number, CorePublicError>} The count after Core increments the current window.
 */
export const bumpRateCounterEffect = (
  env: ApiEnv,
  key: string,
  windowSecs: number,
): Effect.Effect<number, CorePublicError> =>
  decodeCoreReply(
    Schema.Number,
    makeCoreClient(env.CORE).apiBumpRateCounter({
      key,
      windowSecs,
      testPolicy: rateLimitTestPolicy(env),
    }),
  )

export const bumpRateCounter = async (env: ApiEnv, key: string, windowSecs: number): Promise<number> =>
  // oxlint-disable-next-line rules/no-effect-runtime-run -- The OAuth provider's native Worker entrypoint awaits this operation outside the Effect HTTP router.
  Effect.runPromise(bumpRateCounterEffect(env, key, windowSecs))

const checkRateLimit = ({
  request,
  env,
}: ApiRequest['Service']): Effect.Effect<Option.Option<typeof RateLimitResult.Type>> =>
  decodeCoreReply(
    RateLimitResult,
    makeCoreClient(env.CORE).apiCheckRateLimit({
      authorization: request.headers.get('Authorization') ?? undefined,
      ip: request.headers.get('CF-Connecting-IP') ?? undefined,
      testPolicy: rateLimitTestPolicy(env),
    }),
  ).pipe(
    Effect.tapError(() =>
      Effect.sync(() => {
        // Preserve fail-open outage policy without logging credentials or remote diagnostics.
        hostDiagnostics.error('Core rate-limit service unavailable, failing open')
      }),
    ),
    Effect.option,
  )

// HTTP response shaping stays at the API boundary. Policy and storage stay in Core.
export const rateLimitMiddleware = <E, R>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, E, ApiRequest | R> =>
  Effect.gen(function* () {
    const invocation = yield* ApiRequest
    const result = yield* checkRateLimit(invocation)
    const limited = Option.getOrUndefined(result)
    if (limited) {
      return HttpServerResponse.jsonUnsafe(
        { error: 'Too Many Requests' },
        { status: HTTP_TOO_MANY_REQUESTS, headers: { 'Retry-After': String(limited.retryAfter) } },
      )
    }
    return yield* handler
  })
