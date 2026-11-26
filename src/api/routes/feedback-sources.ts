import { Hono } from 'hono'

import { jsonBodyFields } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import {
  createFeedbackSource,
  getFeedbackSource,
  listFeedbackSources,
  revokeFeedbackSource,
  rotateFeedbackSourceToken,
  updateFeedbackSource,
} from '#api/services/feedback-sources.ts'
import { ctxFromHono } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'
import type { HonoEnv } from '#types'

export const feedbackSourcesRouter = new Hono<HonoEnv>()

feedbackSourcesRouter.post('/:id/feedback-sources', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  const projectId = httpContext.req.param('id')
  const raw = await jsonBodyFields(httpContext)
  try {
    return httpContext.json(await createFeedbackSource(ctx, { ...raw, projectId }), HTTP_CREATED)
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

feedbackSourcesRouter.get('/:id/feedback-sources', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  const projectId = httpContext.req.param('id')
  try {
    return httpContext.json(await listFeedbackSources(ctx, { projectId }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

feedbackSourcesRouter.patch('/:id/feedback-sources/:sourceId', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  const projectId = httpContext.req.param('id')
  const sourceId = httpContext.req.param('sourceId')
  const raw = await jsonBodyFields(httpContext)
  try {
    return httpContext.json(await updateFeedbackSource(ctx, { ...raw, projectId, sourceId }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

feedbackSourcesRouter.post('/:id/feedback-sources/:sourceId/rotate', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  const projectId = httpContext.req.param('id')
  const sourceId = httpContext.req.param('sourceId')
  try {
    return httpContext.json(await rotateFeedbackSourceToken(ctx, { projectId, sourceId }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

feedbackSourcesRouter.delete('/:id/feedback-sources/:sourceId', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  const projectId = httpContext.req.param('id')
  const sourceId = httpContext.req.param('sourceId')
  try {
    return httpContext.json(await revokeFeedbackSource(ctx, { projectId, sourceId }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

export const feedbackSourceLookupRouter = new Hono<HonoEnv>()

feedbackSourceLookupRouter.get('/:sourceId', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  const sourceId = httpContext.req.param('sourceId')
  try {
    return httpContext.json(await getFeedbackSource(ctx, { sourceId }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})
