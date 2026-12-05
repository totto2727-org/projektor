import { jsonBody } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { createProject, deleteProject, getProject, getProjectBySlug, updateProject } from '#api/services/projects.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

export const projectsRoutes = [
  workspaceRoute('POST', '/api/projects', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const body = await jsonBody(httpContext.request)
      return jsonResponse(await createProject(ctx, body), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/projects/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const param = pathParam(httpContext, 'id')
    try {
      /*
       * PROJ-376: pretty project URLs pass a slug (e.g. "start-line") here instead
       * of a UUID.
       */
      return jsonResponse(UUID_RE.test(param) ? await getProject(ctx, param) : await getProjectBySlug(ctx, param))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PATCH', '/api/projects/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const body = await jsonBody(httpContext.request)
      return jsonResponse(await updateProject(ctx, pathParam(httpContext, 'id'), body))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/projects/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await deleteProject(ctx, pathParam(httpContext, 'id')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
