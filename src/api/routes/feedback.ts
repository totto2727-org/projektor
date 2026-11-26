import { String, Predicate } from 'effect'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { logger } from 'hono/logger'
import { makeCoreClient, CorePublicError } from 'projektor/core-client'

import { jsonBody, jsonBodyFields } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { bumpRateCounter } from '#api/middleware/rate-limit.ts'
import {
  bulkConvertToIssue,
  bulkMarkReviewed,
  convertFeedbackToIssue,
  getFeedbackSummary,
  listFeedback,
  updateFeedbackStatus,
} from '#api/services/feedback.ts'
import { apiReply } from '#api/services/reply.ts'
import { ctxFromHono } from '#api/services/types.ts'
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
import type { HonoEnv } from '#types'

const BEARER_PREFIX = 'Bearer '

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
  return httpContext.body(null, HTTP_NO_CONTENT, headers)
})

const checkFeedbackRateLimit = async function checkFeedbackRateLimit(
  httpContext: Context<HonoEnv>,
  token: string,
): Promise<Response | null> {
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
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  const tokenHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  // PROJ-867: both counters in parallel; a limiter outage fails open rather than 500ing.
  let tokenCount: number
  let ipCount: number
  try {
    ;[tokenCount, ipCount] = await Promise.all([
      bumpRateCounter(httpContext.env, `feedback:${tokenHash}`, windowSecs),
      bumpRateCounter(httpContext.env, `feedback-ip:${ip}`, windowSecs),
    ])
  } catch (error) {
    hostDiagnostics.error('feedback rate-limit counter unavailable, failing open', { err: globalThis.String(error) })
    return null
  }
  if (tokenCount > tokenLimit || ipCount > ipLimit) {
    return httpContext.json({ error: 'Too Many Requests' }, HTTP_TOO_MANY_REQUESTS)
  }
  return null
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
  const auth = httpContext.req.header('Authorization')
  if (auth?.startsWith(BEARER_PREFIX) !== true) {
    return httpContext.json({ error: 'Unauthorized' }, HTTP_UNAUTHORIZED)
  }
  const token = auth.slice(BEARER_PREFIX.length)
  const origin = httpContext.req.header('Origin') ?? null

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

export const feedbackRouter = new Hono<HonoEnv>()

feedbackRouter.get('/:id/feedback', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  const projectId = httpContext.req.param('id')
  const status = httpContext.req.query('status')
  const sourceId = httpContext.req.query('sourceId')
  try {
    return httpContext.json(await listFeedback(ctx, { projectId, status, sourceId }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

feedbackRouter.get('/:id/feedback/summary', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  const projectId = httpContext.req.param('id')
  try {
    return httpContext.json(await getFeedbackSummary(ctx, { projectId }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

feedbackRouter.patch('/:id/feedback/:feedbackId', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  const projectId = httpContext.req.param('id')
  const feedbackId = httpContext.req.param('feedbackId')
  const raw = await jsonBodyFields(httpContext)
  try {
    return httpContext.json(await updateFeedbackStatus(ctx, { ...raw, projectId, feedbackId }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

feedbackRouter.post('/:id/feedback/bulk-mark-reviewed', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  const projectId = httpContext.req.param('id')
  const raw = await jsonBodyFields(httpContext)
  try {
    return httpContext.json(await bulkMarkReviewed(ctx, { ...raw, projectId }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

feedbackRouter.post('/:id/feedback/bulk-convert-to-issue', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  const projectId = httpContext.req.param('id')
  const raw = await jsonBodyFields(httpContext)
  try {
    return httpContext.json(await bulkConvertToIssue(ctx, { ...raw, projectId }), HTTP_CREATED)
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

feedbackRouter.post('/:id/feedback/:feedbackId/convert-to-issue', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  const projectId = httpContext.req.param('id')
  const feedbackId = httpContext.req.param('feedbackId')
  try {
    return httpContext.json(await convertFeedbackToIssue(ctx, { projectId, feedbackId }), HTTP_CREATED)
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})
