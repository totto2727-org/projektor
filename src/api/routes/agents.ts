import { Effect, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { firstQueryValues, workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import {
  endAgent,
  finishWork,
  heartbeatAgent,
  listActiveAgents,
  registerAgent,
  startWork,
} from '#api/services/agents.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

// PROJ-929: REST parity for the start_work/finish_work MCP tools.

export const agentsRoutes = [
  workspaceRoute('POST', '/api/agents/start-work', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* startWork(ctx, payload), HTTP_CREATED)
      }),
  }),
  workspaceRoute('POST', '/api/agents/finish-work', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* finishWork(ctx, payload))
      }),
  }),
  workspaceRoute('GET', '/api/agents', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const { issueId, projectId, includeStale } = firstQueryValues(httpContext)

      return jsonResponse(yield* listActiveAgents(ctx, { issueId, projectId, includeStale }))
    }),
  ),
  workspaceRoute('POST', '/api/agents', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* registerAgent(ctx, payload), HTTP_CREATED)
      }),
  }),
  workspaceRoute('POST', '/api/agents/:id/heartbeat', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* heartbeatAgent(ctx, { id: pathParam(httpContext, 'id') }))
    }),
  ),
  workspaceRoute('POST', '/api/agents/:id/end', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* endAgent(ctx, { id: pathParam(httpContext, 'id') }))
    }),
  ),
]
