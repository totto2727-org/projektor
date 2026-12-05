import { String, Predicate } from 'effect'
import { HttpServerResponse } from 'effect/http'
import { makeCoreClient, CorePublicError } from 'projektor/core-client'

import { readBearerToken } from '#api/auth/bearer.ts'
import { jsonBody } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { publicRoute, jsonResponse } from '#api/http/route.ts'
import type { RequestInput } from '#api/http/route.ts'
import { bumpRateCounter } from '#api/middleware/rate-limit.ts'
import { apiReply } from '#api/services/reply.ts'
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

const checkFeedbackRateLimit = async function checkFeedbackRateLimit(
  httpContext: RequestInput,
  token: string,
): Promise<HttpServerResponse.HttpServerResponse | undefined> {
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
  const tokenHash = await sha256Hex(token)
  // PROJ-867: both counters in parallel; a limiter outage fails open rather than 500ing.
  try {
    const [tokenCount, ipCount] = await Promise.all([
      bumpRateCounter(httpContext.env, `feedback:${tokenHash}`, windowSecs),
      bumpRateCounter(httpContext.env, `feedback-ip:${ip}`, windowSecs),
    ])
    if (!(tokenCount > tokenLimit || ipCount > ipLimit)) {
      return undefined
    }
  } catch (error) {
    hostDiagnostics.error('feedback rate-limit counter unavailable, failing open', { err: globalThis.String(error) })
    return undefined
  }
  return jsonResponse({ error: 'Too Many Requests' }, HTTP_TOO_MANY_REQUESTS)
}

const parseFeedbackBody = async function parseFeedbackBody(httpContext: RequestInput): Promise<unknown> {
  try {
    return (await jsonBody(httpContext.request)) ?? undefined
  } catch {
    return undefined
  }
}

const submitFeedbackErrorResponse = function submitFeedbackErrorResponse(
  failure: unknown,
): HttpServerResponse.HttpServerResponse {
  /*
   * Endpoint-specific mapping: an unknown/revoked source is an invalid
   * credential (401), an inactive source is a paused resource (403), a bad
   * body is 400. (NotFound → 401 here, unlike every other endpoint.)
   */
  if (failure instanceof CorePublicError) {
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
  throw failure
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
  publicRoute('POST', '/api/feedback/submit', async (httpContext) => {
    const token = readBearerToken(httpContext.request.headers.get('Authorization') ?? undefined)
    if (Predicate.isNullish(token)) {
      return jsonResponse({ error: 'Unauthorized' }, HTTP_UNAUTHORIZED)
    }
    const origin = httpContext.request.headers.get('Origin') ?? undefined

    const rateLimited = await checkFeedbackRateLimit(httpContext, token)
    if (rateLimited) {
      return rateLimited
    }

    const rawBody = await parseFeedbackBody(httpContext)

    try {
      const { id, corsAllowOrigin } = await apiReply(
        ApiSubmittedFeedback,
        makeCoreClient(httpContext.env.CORE).apiSubmitFeedback(token, rawBody, origin),
      )
      const headers =
        Predicate.isNotNullish(corsAllowOrigin) && String.isNonEmpty(corsAllowOrigin)
          ? { 'Access-Control-Allow-Origin': corsAllowOrigin }
          : undefined
      return jsonResponse({ id }, HTTP_CREATED, headers)
    } catch (caughtError) {
      return submitFeedbackErrorResponse(caughtError)
    }
  }),
]
