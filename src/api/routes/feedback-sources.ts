import { Effect, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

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
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        const projectId = pathParam(httpContext, 'id')

        return jsonResponse(yield* createFeedbackSource(ctx, { ...payload, projectId }), HTTP_CREATED)
      }),
  }),
  workspaceRoute('GET', '/api/projects/:id/feedback-sources', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const projectId = pathParam(httpContext, 'id')

      return jsonResponse(yield* listFeedbackSources(ctx, { projectId }))
    }),
  ),
  workspaceRoute('PATCH', '/api/projects/:id/feedback-sources/:sourceId', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        const projectId = pathParam(httpContext, 'id')
        const sourceId = pathParam(httpContext, 'sourceId')

        return jsonResponse(yield* updateFeedbackSource(ctx, { ...payload, projectId, sourceId }))
      }),
  }),
  workspaceRoute('POST', '/api/projects/:id/feedback-sources/:sourceId/rotate', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const projectId = pathParam(httpContext, 'id')
      const sourceId = pathParam(httpContext, 'sourceId')

      return jsonResponse(yield* rotateFeedbackSourceToken(ctx, { projectId, sourceId }))
    }),
  ),
  workspaceRoute('DELETE', '/api/projects/:id/feedback-sources/:sourceId', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const projectId = pathParam(httpContext, 'id')
      const sourceId = pathParam(httpContext, 'sourceId')

      return jsonResponse(yield* revokeFeedbackSource(ctx, { projectId, sourceId }))
    }),
  ),
]

export const feedbackSourceLookupRoutes = [
  workspaceRoute('GET', '/api/feedback-sources/:sourceId', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const sourceId = pathParam(httpContext, 'sourceId')

      return jsonResponse(yield* getFeedbackSource(ctx, { sourceId }))
    }),
  ),
]
