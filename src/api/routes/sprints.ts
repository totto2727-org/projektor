import { Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { firstQueryValues, workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import {
  completeSprint,
  createSprint,
  deleteSprint,
  getSprint,
  listSprints,
  moveIssuesToSprint,
  updateSprint,
} from '#api/services/sprints.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

export const sprintsRoutes = [
  workspaceRoute('GET', '/api/sprints', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const { projectId } = firstQueryValues(httpContext)
    try {
      return jsonResponse(await listSprints(ctx, { projectId }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/sprints', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      return jsonResponse(await createSprint(ctx, payload), HTTP_CREATED)
    },
  }),
  workspaceRoute('GET', '/api/sprints/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await getSprint(ctx, pathParam(httpContext, 'id')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PATCH', '/api/sprints/:id', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      return jsonResponse(await updateSprint(ctx, pathParam(httpContext, 'id'), payload))
    },
  }),
  workspaceRoute('POST', '/api/sprints/:id/complete', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await completeSprint(ctx, pathParam(httpContext, 'id')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/sprints/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await deleteSprint(ctx, pathParam(httpContext, 'id')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/sprints/:id/move-issues', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)

      return jsonResponse(await moveIssuesToSprint(ctx, { ...payload, sprintId: pathParam(httpContext, 'id') }))
    },
  }),
]
