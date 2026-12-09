import { Effect, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { createProject, deleteProject, getProject, getProjectBySlug, updateProject } from '#api/services/projects.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

export const projectsRoutes = [
  workspaceRoute('POST', '/api/projects', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)

        return jsonResponse(yield* createProject(ctx, payload), HTTP_CREATED)
      }),
  }),
  workspaceRoute('GET', '/api/projects/:id', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const param = pathParam(httpContext, 'id')

      /*
       * PROJ-376: pretty project URLs pass a slug (e.g. "start-line") here instead
       * of a UUID.
       */
      return jsonResponse(UUID_RE.test(param) ? yield* getProject(ctx, param) : yield* getProjectBySlug(ctx, param))
    }),
  ),
  workspaceRoute('PATCH', '/api/projects/:id', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)

        return jsonResponse(yield* updateProject(ctx, pathParam(httpContext, 'id'), payload))
      }),
  }),
  workspaceRoute('DELETE', '/api/projects/:id', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* deleteProject(ctx, pathParam(httpContext, 'id')))
    }),
  ),
]
