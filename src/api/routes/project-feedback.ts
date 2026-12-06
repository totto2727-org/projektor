import { Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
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
  workspaceRoute('GET', '/api/projects/:id/feedback', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const projectId = pathParam(httpContext, 'id')
    const status = httpContext.url.searchParams.get('status') ?? undefined
    const sourceId = httpContext.url.searchParams.get('sourceId') ?? undefined
    try {
      return jsonResponse(await listFeedback(ctx, { projectId, status, sourceId }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/projects/:id/feedback/summary', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const projectId = pathParam(httpContext, 'id')
    try {
      return jsonResponse(await getFeedbackSummary(ctx, { projectId }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PATCH', '/api/projects/:id/feedback/:feedbackId', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      const projectId = pathParam(httpContext, 'id')
      const feedbackId = pathParam(httpContext, 'feedbackId')

      return jsonResponse(await updateFeedbackStatus(ctx, { ...payload, projectId, feedbackId }))
    },
  }),
  workspaceRoute('POST', '/api/projects/:id/feedback/bulk-mark-reviewed', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      const projectId = pathParam(httpContext, 'id')

      return jsonResponse(await bulkMarkReviewed(ctx, { ...payload, projectId }))
    },
  }),
  workspaceRoute('POST', '/api/projects/:id/feedback/bulk-convert-to-issue', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      const projectId = pathParam(httpContext, 'id')

      return jsonResponse(await bulkConvertToIssue(ctx, { ...payload, projectId }), HTTP_CREATED)
    },
  }),
  workspaceRoute('POST', '/api/projects/:id/feedback/:feedbackId/convert-to-issue', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const projectId = pathParam(httpContext, 'id')
    const feedbackId = pathParam(httpContext, 'feedbackId')
    try {
      return jsonResponse(await convertFeedbackToIssue(ctx, { projectId, feedbackId }), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
