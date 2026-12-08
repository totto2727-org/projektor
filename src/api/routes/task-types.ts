import { Effect, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { createTaskType, deleteTaskType, listTaskTypes, updateTaskType } from '#api/services/task-types.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

export const taskTypesRoutes = [
  workspaceRoute('GET', '/api/task-types', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* listTaskTypes(ctx))
    }),
  ),
  workspaceRoute('POST', '/api/task-types', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* createTaskType(ctx, payload), HTTP_CREATED)
      }),
  }),
  workspaceRoute('PATCH', '/api/task-types/:id', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* updateTaskType(ctx, pathParam(httpContext, 'id'), payload))
      }),
  }),
  workspaceRoute('DELETE', '/api/task-types/:id', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* deleteTaskType(ctx, pathParam(httpContext, 'id')))
    }),
  ),
]
