import { jsonBody } from '#api/http/body.ts'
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
  workspaceRoute('POST', '/api/task-types', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await createTaskType(ctx, await jsonBody(httpContext.request)), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PATCH', '/api/task-types/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await updateTaskType(ctx, pathParam(httpContext, 'id'), await jsonBody(httpContext.request)))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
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
