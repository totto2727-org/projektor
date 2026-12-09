import { Effect, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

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
  workspaceRoute('GET', '/api/custom-fields', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const projectId = httpContext.url.searchParams.get('projectId') ?? undefined

      return jsonResponse(yield* listCustomFieldDefs(ctx, projectId))
    }),
  ),
  workspaceRoute('POST', '/api/custom-fields', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* createCustomFieldDef(ctx, payload), HTTP_CREATED)
      }),
  }),
  workspaceRoute('PATCH', '/api/custom-fields/:id', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* updateCustomFieldDef(ctx, pathParam(httpContext, 'id'), payload))
      }),
  }),
  workspaceRoute('DELETE', '/api/custom-fields/:id', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* deleteCustomFieldDef(ctx, pathParam(httpContext, 'id')))
    }),
  ),
]
