import { Effect, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { createTaskStatus, deleteTaskStatus, listTaskStatuses, updateTaskStatus } from '#api/services/task-statuses.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

export const taskStatusesRoutes = [
  workspaceRoute({ method: 'GET', conditional: true }, '/api/task-statuses', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* listTaskStatuses(ctx))
    }),
  ),
  workspaceRoute('POST', '/api/task-statuses', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* createTaskStatus(ctx, payload), HTTP_CREATED)
      }),
  }),
  workspaceRoute('PATCH', '/api/task-statuses/:id', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* updateTaskStatus(ctx, pathParam(httpContext, 'id'), payload))
      }),
  }),
  workspaceRoute('DELETE', '/api/task-statuses/:id', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* deleteTaskStatus(ctx, pathParam(httpContext, 'id')))
    }),
  ),
]
