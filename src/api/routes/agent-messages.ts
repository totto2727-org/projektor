import { Effect, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { firstQueryValues, workspaceRoute, jsonResponse } from '#api/http/route.ts'
import { listMessages, postMessage } from '#api/services/agent-messages.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

export const agentMessagesRoutes = [
  workspaceRoute('GET', '/api/agent-messages', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const { scope, cursor, limit } = firstQueryValues(httpContext)

      return jsonResponse(yield* listMessages(ctx, { scope, cursor, limit }))
    }),
  ),
  workspaceRoute('POST', '/api/agent-messages', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* postMessage(ctx, payload), HTTP_CREATED)
      }),
  }),
]
