import { Schema } from 'effect'
import type { Context, Next } from 'hono'
import { makeCoreClient } from 'projektor/core-client'

import { apiReply } from '#api/services/reply.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { HTTP_TOO_MANY_REQUESTS } from '#contracts/http-status.ts'
import { RateLimitResult, rateLimitTestPolicy } from '#contracts/request-rate-limit.ts'
import type { ApiEnv, HonoEnv } from '#types'

export { LIMITER_TIMEOUT_MS, rateLimiterObjectName } from '#contracts/request-rate-limit.ts'

/**
 * Auth failures share the same Core-owned counter backend as normal requests.
 *
 * @param {ApiEnv} env The API bindings and optional test policy.
 * @param {string} key The counter key for the request category.
 * @param {number} windowSecs The fixed window length in seconds.
 * @returns {Promise<number>} The count after Core increments the current window.
 */
export const bumpRateCounter = async function bumpRateCounter(
  env: ApiEnv,
  key: string,
  windowSecs: number,
): Promise<number> {
  return apiReply(
    Schema.Number,
    makeCoreClient(env.CORE).apiBumpRateCounter({
      key,
      windowSecs,
      testPolicy: rateLimitTestPolicy(env),
    }),
  )
}

const checkRateLimit = async function checkRateLimit(
  httpContext: Context<HonoEnv>,
): Promise<NonNullable<typeof RateLimitResult.Type> | undefined> {
  try {
    const result = await apiReply(
      RateLimitResult,
      makeCoreClient(httpContext.env.CORE).apiCheckRateLimit({
        authorization: httpContext.req.header('Authorization'),
        ip: httpContext.req.header('CF-Connecting-IP'),
        testPolicy: rateLimitTestPolicy(httpContext.env),
      }),
    )
    return result ?? undefined
  } catch {
    // Preserve fail-open outage policy without logging credentials or remote diagnostics.
    hostDiagnostics.error('Core rate-limit service unavailable, failing open')
    return undefined
  }
}

/**
 * HTTP response shaping stays at the API boundary, policy and storage do not.
 *
 * @param {Context<HonoEnv>} httpContext The request and API bindings.
 * @param {Next} continueRequest The next handler for an allowed request.
 * @returns {Promise<Response | undefined>} The rejection response when limited, or undefined after continuing.
 */
export const rateLimitMiddleware = async function rateLimitMiddleware(
  httpContext: Context<HonoEnv>,
  continueRequest: Next,
): Promise<Response | undefined> {
  const limited = await checkRateLimit(httpContext)
  if (limited) {
    httpContext.header('Retry-After', String(limited.retryAfter))
    return httpContext.json({ error: 'Too Many Requests' }, HTTP_TOO_MANY_REQUESTS)
  }
  await continueRequest()
  return undefined
}
