import { Context, Effect, Predicate } from 'effect'
import { HttpRouter } from 'effect/http'

import { insufficientScopeChallenge } from '#api/auth/challenge.ts'
import { workspaceRoute } from '#api/http/route.ts'
import { McpInvocation } from '#api/mcp/invocation.ts'
import { mcpServer, MCP_PATH } from '#api/mcp/server.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_FORBIDDEN } from '#contracts/http-status.ts'
import { limitStructuredHttpBody } from '#contracts/structured-body-budget.ts'

const transport = HttpRouter.toWebHandler(mcpServer, { disableLogger: true, middleware: limitStructuredHttpBody })

export const mcpRoute = workspaceRoute('*', MCP_PATH, (input) =>
  Effect.gen(function* () {
    const service = serviceContext(input)
    const authorization = { denied: false }
    const context = Context.make(McpInvocation, {
      service,
      scopes: input.identity.principal.tokenScopes,
      url: input.url,
      denyScope: () => {
        authorization.denied = true
      },
    })
    const response = yield* Effect.tryPromise({
      try: async () => transport.handler(input.request, context),
      catch: (error) => error,
    })
    if (!authorization.denied) {
      return response
    }
    const headers = new Headers(response.headers)
    headers.set('WWW-Authenticate', insufficientScopeChallenge(input.url.href, service.workspaceId))
    // Keep the official MCP body intact while exposing OAuth step-up at the HTTP boundary.
    return new Response(Predicate.isNullish(response.body) ? undefined : response.body, {
      status: HTTP_FORBIDDEN,
      headers,
    })
  }),
)
