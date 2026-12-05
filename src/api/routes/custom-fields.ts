import { jsonBody } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import {
  createCustomFieldDef,
  deleteCustomFieldDef,
  listCustomFieldDefs,
  updateCustomFieldDef,
} from '#api/services/custom-fields.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

export const customFieldsRoutes = [
  workspaceRoute('GET', '/api/custom-fields', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const projectId = httpContext.url.searchParams.get('projectId') ?? undefined
    try {
      return jsonResponse(await listCustomFieldDefs(ctx, projectId))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/custom-fields', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await createCustomFieldDef(ctx, await jsonBody(httpContext.request)), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PATCH', '/api/custom-fields/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(
        await updateCustomFieldDef(ctx, pathParam(httpContext, 'id'), await jsonBody(httpContext.request)),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/custom-fields/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await deleteCustomFieldDef(ctx, pathParam(httpContext, 'id')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
