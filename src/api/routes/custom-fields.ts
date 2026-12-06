import { Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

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
  workspaceRoute('POST', '/api/custom-fields', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      return jsonResponse(await createCustomFieldDef(ctx, payload), HTTP_CREATED)
    },
  }),
  workspaceRoute('PATCH', '/api/custom-fields/:id', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      return jsonResponse(await updateCustomFieldDef(ctx, pathParam(httpContext, 'id'), payload))
    },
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
