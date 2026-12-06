import { Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { createTaskType, deleteTaskType, listTaskTypes, updateTaskType } from '#api/services/task-types.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

export const taskTypesRoutes = [
  workspaceRoute('GET', '/api/task-types', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await listTaskTypes(ctx))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/task-types', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      return jsonResponse(await createTaskType(ctx, payload), HTTP_CREATED)
    },
  }),
  workspaceRoute('PATCH', '/api/task-types/:id', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      return jsonResponse(await updateTaskType(ctx, pathParam(httpContext, 'id'), payload))
    },
  }),
  workspaceRoute('DELETE', '/api/task-types/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await deleteTaskType(ctx, pathParam(httpContext, 'id')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
