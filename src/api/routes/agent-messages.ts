import { Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { firstQueryValues, workspaceRoute, jsonResponse } from '#api/http/route.ts'
import { listMessages, postMessage } from '#api/services/agent-messages.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

export const agentMessagesRoutes = [
  workspaceRoute('GET', '/api/agent-messages', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const { scope, cursor, limit } = firstQueryValues(httpContext)
    try {
      return jsonResponse(await listMessages(ctx, { scope, cursor, limit }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/agent-messages', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      return jsonResponse(await postMessage(ctx, payload), HTTP_CREATED)
    },
  }),
]
