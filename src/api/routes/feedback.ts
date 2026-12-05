import { Effect, Option, Predicate, Result, String } from 'effect'
import { HttpServerResponse } from 'effect/http'
import { decodeCoreReply, makeCoreClient } from 'projektor/core-client'
import type { CorePublicError } from 'projektor/core-client'

import { readBearerToken } from '#api/auth/bearer.ts'
import { jsonBody } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { publicRoute, jsonResponse } from '#api/http/route.ts'
import type { RequestInput } from '#api/http/route.ts'
import { bumpRateCounterEffect } from '#api/middleware/rate-limit.ts'
import { ApiSubmittedFeedback } from '#contracts/api-public.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import {
  HTTP_FORBIDDEN,
  HTTP_NOT_FOUND,
  HTTP_BAD_REQUEST,
  HTTP_CREATED,
  HTTP_NO_CONTENT,
  HTTP_TOO_MANY_REQUESTS,
  HTTP_UNAUTHORIZED,
} from '#contracts/http-status.ts'
import { parseRateLimitSetting } from '#contracts/request-rate-limit.ts'
import { sha256Hex } from '#contracts/sha256.ts'

/*
 * Anonymous end-user feedback preflight. We cannot know the source (no token on a
 * preflight), so reflect the requesting Origin; the POST response is what actually
 * enforces the per-source allow-list.
 */

const checkFeedbackRateLimit = Effect.fn('projektor.api.feedback.rateLimit')(function* (
  httpContext: RequestInput,
  token: string,
) {
  /*
   * Dual-keyed rate limit (token hash + IP) — reject if either trips its bucket.
   * Dedicated PROJ-378 env vars, not RATE_LIMIT_API_MAX/RATE_LIMIT_AUTH_MAX: this
   * route runs outside the global rateLimitMiddleware chain (mounted before it),
   * and anonymous feedback traffic must not share a budget with authenticated callers.
   */
  const windowSecs = parseRateLimitSetting(httpContext.env.RATE_LIMIT_WINDOW_SECS ?? '60')
  const tokenLimit = parseRateLimitSetting(httpContext.env.RATE_LIMIT_FEEDBACK_MAX ?? '30')
  const ipLimit = parseRateLimitSetting(httpContext.env.RATE_LIMIT_FEEDBACK_IP_MAX ?? '100')
  const ip = httpContext.request.headers.get('CF-Connecting-IP') ?? '127.0.0.1'
  const tokenHash = yield* Effect.tryPromise({ try: async () => sha256Hex(token), catch: (error) => error })
  // PROJ-867: both counters in parallel; a limiter outage fails open rather than 500ing.
  const counts = yield* Effect.result(
    Effect.all(
      [
        bumpRateCounterEffect(httpContext.env, `feedback:${tokenHash}`, windowSecs),
        bumpRateCounterEffect(httpContext.env, `feedback-ip:${ip}`, windowSecs),
      ],
      { concurrency: 'unbounded' },
    ),
  )
  if (Result.isFailure(counts)) {
    hostDiagnostics.error('feedback rate-limit counter unavailable, failing open', {
      err: globalThis.String(counts.failure),
    })
    return Option.none()
  }
  const [tokenCount, ipCount] = counts.success
  return tokenCount > tokenLimit || ipCount > ipLimit
    ? Option.some(jsonResponse({ error: 'Too Many Requests' }, HTTP_TOO_MANY_REQUESTS))
    : Option.none()
})

const parseFeedbackBody = (request: Request): Effect.Effect<unknown> =>
  Effect.tryPromise(async () => jsonBody(request)).pipe(
    Effect.option,
    Effect.map((body) => Option.getOrUndefined(body) ?? undefined),
  )

const submitFeedbackErrorResponse = function submitFeedbackErrorResponse(
  failure: CorePublicError,
): HttpServerResponse.HttpServerResponse {
  /*
   * Endpoint-specific mapping: an unknown/revoked source is an invalid
   * credential (401), an inactive source is a paused resource (403), a bad
   * body is 400. (NotFound → 401 here, unlike every other endpoint.)
   */
  if (failure.kind === 'validation') {
    return jsonResponse({ error: failure.details }, HTTP_BAD_REQUEST)
  }
  if (failure.status === HTTP_FORBIDDEN || failure.status === HTTP_NOT_FOUND) {
    return jsonResponse(
      { error: failure.message },
      failure.status === HTTP_NOT_FOUND ? HTTP_UNAUTHORIZED : HTTP_FORBIDDEN,
    )
  }
  return serviceErrToResponse(failure)
}

export const feedbackPublicRoutes = [
  publicRoute('OPTIONS', '/api/feedback/submit', (httpContext) => {
    const origin = httpContext.request.headers.get('Origin') ?? undefined
    const headers: Record<string, string> = {
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
    }
    if (Predicate.isNotNullish(origin) && String.isNonEmpty(origin)) {
      headers['Access-Control-Allow-Origin'] = origin
    }
    return HttpServerResponse.empty({ status: HTTP_NO_CONTENT, headers })
  }),
  publicRoute('POST', '/api/feedback/submit', (httpContext) =>
    Effect.gen(function* () {
      const token = readBearerToken(httpContext.request.headers.get('Authorization') ?? undefined)
      if (Predicate.isNullish(token)) {
        return jsonResponse({ error: 'Unauthorized' }, HTTP_UNAUTHORIZED)
      }
      const origin = httpContext.request.headers.get('Origin') ?? undefined

      const rateLimited = yield* checkFeedbackRateLimit(httpContext, token)
      if (Option.isSome(rateLimited)) {
        return rateLimited.value
      }

      const rawBody = yield* parseFeedbackBody(httpContext.request)

      return yield* decodeCoreReply(
        ApiSubmittedFeedback,
        makeCoreClient(httpContext.env.CORE).apiSubmitFeedback(token, rawBody, origin),
      ).pipe(
        Effect.match({
          onFailure: submitFeedbackErrorResponse,
          onSuccess: ({ id, corsAllowOrigin }) => {
            const headers =
              Predicate.isNotNullish(corsAllowOrigin) && String.isNonEmpty(corsAllowOrigin)
                ? { 'Access-Control-Allow-Origin': corsAllowOrigin }
                : undefined
            return jsonResponse({ id }, HTTP_CREATED, headers)
          },
        }),
      )
    }),
  ),
]
