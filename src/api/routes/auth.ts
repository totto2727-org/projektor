import { Effect, Schema } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { decodeCoreReply, makeCoreClient } from 'projektor/core-client'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { publicRoute, authenticatedRoute, pathParam, jsonResponse, payloadError } from '#api/http/route.ts'
import { requireInteractiveHuman } from '#api/middleware/auth.ts'
import { apiReply } from '#api/services/reply.ts'
import { ApiUserBootstrap } from '#contracts/api-auth.ts'
import { HTTP_CREATED, HTTP_FOUND } from '#contracts/http-status.ts'

const isSafeRedirectPath = function isSafeRedirectPath(url: string): boolean {
  return url.startsWith('/') && !url.startsWith('//')
}

const HUMAN_SESSION_REQUIRED =
  'Personal access tokens can only be created or revoked from a signed-in browser session, not with an API token or connected app.'

export const authRoutes = [
  publicRoute('GET', '/auth/login', (httpContext) => {
    const requested = httpContext.url.searchParams.get('redirect_url') ?? '/'
    return HttpServerResponse.redirect(isSafeRedirectPath(requested) ? requested : '/', { status: HTTP_FOUND })
  }),
  authenticatedRoute('GET', '/auth/me', async (httpContext) => {
    try {
      const result = await apiReply(
        ApiUserBootstrap,
        makeCoreClient(httpContext.env.CORE).apiUserBootstrap(httpContext.identity.actor),
      )
      return jsonResponse(result)
    } catch (error) {
      return serviceErrToResponse(error)
    }
  }),
  authenticatedRoute('POST', '/auth/tokens', (httpContext) =>
    Effect.gen(function* () {
      const denied = requireInteractiveHuman(httpContext.identity.principal.auth, HUMAN_SESSION_REQUIRED)
      if (denied) {
        return denied
      }
      const body = yield* HttpServerRequest.schemaBodyJson(Schema.JsonObject).pipe(Effect.mapError(payloadError))
      const result = yield* decodeCoreReply(
        Schema.Struct({ token: Schema.String }),
        makeCoreClient(httpContext.env.CORE).apiCreateUserToken(httpContext.identity.actor, body),
      )
      return jsonResponse(result, HTTP_CREATED)
    }),
  ),
  authenticatedRoute('DELETE', '/auth/tokens/:id', async (httpContext) => {
    const denied = requireInteractiveHuman(httpContext.identity.principal.auth, HUMAN_SESSION_REQUIRED)
    if (denied) {
      return denied
    }
    try {
      const result = await apiReply(
        Schema.Struct({ ok: Schema.Boolean }),
        makeCoreClient(httpContext.env.CORE).apiDeleteUserToken(
          httpContext.identity.actor,
          pathParam(httpContext, 'id'),
        ),
      )
      return jsonResponse(result)
    } catch (error) {
      return serviceErrToResponse(error)
    }
  }),
]
