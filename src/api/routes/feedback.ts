import { String, Predicate } from 'effect'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { logger } from 'hono/logger'
import { makeCoreClient, CorePublicError } from 'projektor/core-client'

import { readBearerToken } from '#api/auth/bearer.ts'
import { jsonBody } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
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
import type { HonoEnv } from '#types'

export const feedbackPublicRouter = new Hono<HonoEnv>()

/*
 * PROJ-378: this router is mounted ahead of the global app.use("*", logger())
 * in worker.ts (see Step 6 below), so it needs its own logging or submit
 * requests go unlogged entirely.
 */
feedbackPublicRouter.use('*', logger())

/*
 * Anonymous end-user feedback preflight. We cannot know the source (no token on a
 * preflight), so reflect the requesting Origin; the POST response is what actually
 * enforces the per-source allow-list.
 */
feedbackPublicRouter.options('/submit', (httpContext) => {
  const origin = httpContext.req.header('Origin')
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
  }
  if (Predicate.isNotNullish(origin) && String.isNonEmpty(origin)) {
    headers['Access-Control-Allow-Origin'] = origin
  }
  // oxlint-disable-next-line unicorn/no-null -- Hono requires a null body for a bodyless 204 response.
  return httpContext.body(null, HTTP_NO_CONTENT, headers)
})

const checkFeedbackRateLimit = async function checkFeedbackRateLimit(
  httpContext: Context<HonoEnv>,
  token: string,
): Promise<Response | undefined> {
  /*
   * Dual-keyed rate limit (token hash + IP) — reject if either trips its bucket.
   * Dedicated PROJ-378 env vars, not RATE_LIMIT_API_MAX/RATE_LIMIT_AUTH_MAX: this
   * route runs outside the global rateLimitMiddleware chain (mounted before it),
   * and anonymous feedback traffic must not share a budget with authenticated callers.
   */
  const windowSecs = parseRateLimitSetting(httpContext.env.RATE_LIMIT_WINDOW_SECS ?? '60')
  const tokenLimit = parseRateLimitSetting(httpContext.env.RATE_LIMIT_FEEDBACK_MAX ?? '30')
  const ipLimit = parseRateLimitSetting(httpContext.env.RATE_LIMIT_FEEDBACK_IP_MAX ?? '100')
  const ip = httpContext.req.header('CF-Connecting-IP') ?? '127.0.0.1'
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
  return httpContext.json({ error: 'Too Many Requests' }, HTTP_TOO_MANY_REQUESTS)
}

const parseFeedbackBody = async function parseFeedbackBody(httpContext: Context<HonoEnv>): Promise<unknown> {
  try {
    return await jsonBody(httpContext)
  } catch {
    return {}
  }
}

const submitFeedbackErrorResponse = function submitFeedbackErrorResponse(
  httpContext: Context<HonoEnv>,
  failure: unknown,
): Response {
  /*
   * Endpoint-specific mapping: an unknown/revoked source is an invalid
   * credential (401), an inactive source is a paused resource (403), a bad
   * body is 400. (NotFound → 401 here, unlike every other endpoint.)
   */
  if (failure instanceof CorePublicError) {
    if (failure.kind === 'validation') {
      return httpContext.json({ error: failure.details }, HTTP_BAD_REQUEST)
    }
    if (failure.status === HTTP_FORBIDDEN || failure.status === HTTP_NOT_FOUND) {
      return httpContext.json(
        { error: failure.message },
        failure.status === HTTP_NOT_FOUND ? HTTP_UNAUTHORIZED : HTTP_FORBIDDEN,
      )
    }
    return serviceErrToResponse(httpContext, failure)
  }
  throw failure
}

feedbackPublicRouter.post('/submit', async (httpContext) => {
  const token = readBearerToken(httpContext.req.header('Authorization'))
  if (Predicate.isNullish(token)) {
    return httpContext.json({ error: 'Unauthorized' }, HTTP_UNAUTHORIZED)
  }
  const origin = httpContext.req.raw.headers.get('Origin')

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
    if (Predicate.isNotNullish(corsAllowOrigin) && String.isNonEmpty(corsAllowOrigin)) {
      httpContext.header('Access-Control-Allow-Origin', corsAllowOrigin)
    }
    return httpContext.json({ id }, HTTP_CREATED)
  } catch (caughtError) {
    return submitFeedbackErrorResponse(httpContext, caughtError)
  }
})
