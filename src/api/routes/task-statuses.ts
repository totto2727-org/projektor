import { Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { createTaskStatus, deleteTaskStatus, listTaskStatuses, updateTaskStatus } from '#api/services/task-statuses.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

export const taskStatusesRoutes = [
  workspaceRoute({ method: 'GET', conditional: true }, '/api/task-statuses', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await listTaskStatuses(ctx))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/task-statuses', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      return jsonResponse(await createTaskStatus(ctx, payload), HTTP_CREATED)
    },
  }),
  workspaceRoute('PATCH', '/api/task-statuses/:id', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      return jsonResponse(await updateTaskStatus(ctx, pathParam(httpContext, 'id'), payload))
    },
  }),
  workspaceRoute('DELETE', '/api/task-statuses/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await deleteTaskStatus(ctx, pathParam(httpContext, 'id')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
