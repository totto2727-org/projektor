import { Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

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
  workspaceRoute('POST', '/api/projects/:id/feedback-sources', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      const projectId = pathParam(httpContext, 'id')

      return jsonResponse(await createFeedbackSource(ctx, { ...payload, projectId }), HTTP_CREATED)
    },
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
  workspaceRoute('PATCH', '/api/projects/:id/feedback-sources/:sourceId', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      const projectId = pathParam(httpContext, 'id')
      const sourceId = pathParam(httpContext, 'sourceId')

      return jsonResponse(await updateFeedbackSource(ctx, { ...payload, projectId, sourceId }))
    },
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
