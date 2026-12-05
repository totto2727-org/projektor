import { jsonBodyFields } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import {
  createFeedbackSource,
  getFeedbackSource,
  listFeedbackSources,
  revokeFeedbackSource,
  rotateFeedbackSourceToken,
  updateFeedbackSource,
} from '#api/services/feedback-sources.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

export const feedbackSourcesRoutes = [
  workspaceRoute('POST', '/api/projects/:id/feedback-sources', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const projectId = pathParam(httpContext, 'id')
    const raw = await jsonBodyFields(httpContext.request)
    try {
      return jsonResponse(await createFeedbackSource(ctx, { ...raw, projectId }), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/projects/:id/feedback-sources', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const projectId = pathParam(httpContext, 'id')
    try {
      return jsonResponse(await listFeedbackSources(ctx, { projectId }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PATCH', '/api/projects/:id/feedback-sources/:sourceId', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const projectId = pathParam(httpContext, 'id')
    const sourceId = pathParam(httpContext, 'sourceId')
    const raw = await jsonBodyFields(httpContext.request)
    try {
      return jsonResponse(await updateFeedbackSource(ctx, { ...raw, projectId, sourceId }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/projects/:id/feedback-sources/:sourceId/rotate', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const projectId = pathParam(httpContext, 'id')
    const sourceId = pathParam(httpContext, 'sourceId')
    try {
      return jsonResponse(await rotateFeedbackSourceToken(ctx, { projectId, sourceId }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/projects/:id/feedback-sources/:sourceId', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const projectId = pathParam(httpContext, 'id')
    const sourceId = pathParam(httpContext, 'sourceId')
    try {
      return jsonResponse(await revokeFeedbackSource(ctx, { projectId, sourceId }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]

export const feedbackSourceLookupRoutes = [
  workspaceRoute('GET', '/api/feedback-sources/:sourceId', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const sourceId = pathParam(httpContext, 'sourceId')
    try {
      return jsonResponse(await getFeedbackSource(ctx, { sourceId }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
