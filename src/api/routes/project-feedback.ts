import { Effect, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import {
  bulkConvertToIssue,
  bulkMarkReviewed,
  convertFeedbackToIssue,
  getFeedbackSummary,
  listFeedback,
  updateFeedbackStatus,
} from '#api/services/feedback.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

export const feedbackRoutes = [
  workspaceRoute('GET', '/api/projects/:id/feedback', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const projectId = pathParam(httpContext, 'id')
      const status = httpContext.url.searchParams.get('status') ?? undefined
      const sourceId = httpContext.url.searchParams.get('sourceId') ?? undefined

      return jsonResponse(yield* listFeedback(ctx, { projectId, status, sourceId }))
    }),
  ),
  workspaceRoute('GET', '/api/projects/:id/feedback/summary', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const projectId = pathParam(httpContext, 'id')

      return jsonResponse(yield* getFeedbackSummary(ctx, { projectId }))
    }),
  ),
  workspaceRoute('PATCH', '/api/projects/:id/feedback/:feedbackId', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        const projectId = pathParam(httpContext, 'id')
        const feedbackId = pathParam(httpContext, 'feedbackId')

        return jsonResponse(yield* updateFeedbackStatus(ctx, { ...payload, projectId, feedbackId }))
      }),
  }),
  workspaceRoute('POST', '/api/projects/:id/feedback/bulk-mark-reviewed', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        const projectId = pathParam(httpContext, 'id')

        return jsonResponse(yield* bulkMarkReviewed(ctx, { ...payload, projectId }))
      }),
  }),
  workspaceRoute('POST', '/api/projects/:id/feedback/bulk-convert-to-issue', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        const projectId = pathParam(httpContext, 'id')

        return jsonResponse(yield* bulkConvertToIssue(ctx, { ...payload, projectId }), HTTP_CREATED)
      }),
  }),
  workspaceRoute('POST', '/api/projects/:id/feedback/:feedbackId/convert-to-issue', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const projectId = pathParam(httpContext, 'id')
      const feedbackId = pathParam(httpContext, 'feedbackId')

      return jsonResponse(yield* convertFeedbackToIssue(ctx, { projectId, feedbackId }), HTTP_CREATED)
    }),
  ),
]
