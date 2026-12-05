import { Hono } from 'hono'

import { jsonBodyFields } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import {
  bulkConvertToIssue,
  bulkMarkReviewed,
  convertFeedbackToIssue,
  getFeedbackSummary,
  listFeedback,
  updateFeedbackStatus,
} from '#api/services/feedback.ts'
import { ctxFromHono } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'
import type { HonoEnv } from '#types'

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
