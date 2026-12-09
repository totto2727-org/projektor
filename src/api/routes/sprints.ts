import { Effect, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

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
  workspaceRoute('GET', '/api/sprints', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const { projectId } = firstQueryValues(httpContext)

      return jsonResponse(yield* listSprints(ctx, { projectId }))
    }),
  ),
  workspaceRoute('POST', '/api/sprints', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* createSprint(ctx, payload), HTTP_CREATED)
      }),
  }),
  workspaceRoute('GET', '/api/sprints/:id', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* getSprint(ctx, pathParam(httpContext, 'id')))
    }),
  ),
  workspaceRoute('PATCH', '/api/sprints/:id', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* updateSprint(ctx, pathParam(httpContext, 'id'), payload))
      }),
  }),
  workspaceRoute('POST', '/api/sprints/:id/complete', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* completeSprint(ctx, pathParam(httpContext, 'id')))
    }),
  ),
  workspaceRoute('DELETE', '/api/sprints/:id', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* deleteSprint(ctx, pathParam(httpContext, 'id')))
    }),
  ),
  workspaceRoute('POST', '/api/sprints/:id/move-issues', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)

        return jsonResponse(yield* moveIssuesToSprint(ctx, { ...payload, sprintId: pathParam(httpContext, 'id') }))
      }),
  }),
]
