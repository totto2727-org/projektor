import { jsonBody } from '#api/http/body.ts'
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
  workspaceRoute('POST', '/api/task-statuses', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await createTaskStatus(ctx, await jsonBody(httpContext.request)), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PATCH', '/api/task-statuses/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(
        await updateTaskStatus(ctx, pathParam(httpContext, 'id'), await jsonBody(httpContext.request)),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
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
