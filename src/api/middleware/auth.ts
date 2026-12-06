import { Effect, Option, Predicate, Schema, String } from 'effect'
import { HttpServerResponse } from 'effect/http'
import { decodeCoreReply, makeCoreClient } from 'projektor/core-client'
import type { CorePublicError } from 'projektor/core-client'

import { readBearerToken } from '#api/auth/bearer.ts'
import { unauthorizedChallenge } from '#api/auth/challenge.ts'
import { ApiIdentity, ApiRequest } from '#api/http/request.ts'
import { ApiPrincipal, VerifiedApiOauthGrant, isInteractiveBrowserSession } from '#contracts/api-auth.ts'
import type { ApiUser, CoreActor } from '#contracts/api-auth.ts'
import { capabilityForMethod, tokenAllows } from '#contracts/auth-scopes.ts'
import { HTTP_FORBIDDEN, HTTP_TOO_MANY_REQUESTS, HTTP_UNAUTHORIZED } from '#contracts/http-status.ts'
import { parseRateLimitSetting } from '#contracts/request-rate-limit.ts'

import { bumpRateCounterEffect } from './rate-limit.ts'
import { mcpWorkspaceIdFromPath } from './workspace.ts'

export type AuthUser = typeof ApiUser.Type

export const isPublicViewer = function isPublicViewer(user: Readonly<{ email: string }>): boolean {
  return user.email === 'public-viewer@projektor.local'
}

export const requireInteractiveHuman = (
  auth: ApiIdentity['Service']['principal']['auth'],
  message: string,
): HttpServerResponse.HttpServerResponse | undefined =>
  isInteractiveBrowserSession(auth)
    ? undefined
    : HttpServerResponse.jsonUnsafe({ error: message }, { status: HTTP_FORBIDDEN })

const ACCESS_COOKIE_PREFIX = 'CF_Authorization='

const accessCookie = function accessCookie(cookie: string): string | undefined {
  return cookie
    .split(';')
    .map((value) => value.trim())
    .find((value) => value.startsWith(ACCESS_COOKIE_PREFIX))
    ?.slice(ACCESS_COOKIE_PREFIX.length)
}

/** Only provider-created execution props, never public request headers, become OAuth proof. */
const decodeVerifiedOauthGrant = Schema.decodeUnknownOption(VerifiedApiOauthGrant)

const requestActor = function requestActor({ request, executionCtx }: ApiRequest['Service']): CoreActor {
  const bearer = readBearerToken(request.headers.get('Authorization'))
  const accessJwt = request.headers.get('Cf-Access-Jwt-Assertion') ?? accessCookie(request.headers.get('Cookie') ?? '')
  const verified = decodeVerifiedOauthGrant(executionCtx.props)
  return {
    requestUrl: request.url,
    method: request.method,
    ...(Predicate.isNotNullish(accessJwt) ? { accessJwt } : undefined),
    ...(Predicate.isNotNullish(bearer) ? { bearer } : undefined),
    ...(Option.isSome(verified) ? { verifiedOauthGrant: verified.value } : undefined),
  }
}

const authenticate = (
  { env }: ApiRequest['Service'],
  actor: CoreActor,
): Effect.Effect<typeof ApiPrincipal.Type, CorePublicError> =>
  decodeCoreReply(ApiPrincipal, makeCoreClient(env.CORE).apiAuthenticate(actor))

/** Best-effort consumers can use the same proof and authentication without rendering an HTTP denial. */
export const authenticateRequest = ApiRequest.pipe(
  Effect.flatMap((invocation) => {
    const actor = requestActor(invocation)
    return authenticate(invocation, actor).pipe(Effect.map((principal) => ({ actor, principal })))
  }),
)

const authFailureLimited = ({ request, env }: ApiRequest['Service']): Effect.Effect<boolean> =>
  bumpRateCounterEffect(
    env,
    `authfail:${request.headers.get('CF-Connecting-IP') ?? '127.0.0.1'}`,
    parseRateLimitSetting(env.RATE_LIMIT_WINDOW_SECS ?? '60'),
  ).pipe(
    Effect.map((count) => count > parseRateLimitSetting(env.RATE_LIMIT_AUTH_FAIL_MAX ?? '50')),
    Effect.orElseSucceed(() => false),
  )

const authFailureResponse = (
  invocation: ApiRequest['Service'],
  actor: CoreActor,
  { status, message }: Readonly<{ status: number; message: string }>,
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function* () {
    const limited =
      status === HTTP_UNAUTHORIZED && Predicate.isNotNullish(actor.bearer) && (yield* authFailureLimited(invocation))
    if (limited) {
      return HttpServerResponse.jsonUnsafe({ error: 'Too Many Requests' }, { status: HTTP_TOO_MANY_REQUESTS })
    }
    const workspaceId = mcpWorkspaceIdFromPath(new URL(actor.requestUrl).pathname)
    const headers =
      status === HTTP_UNAUTHORIZED && Predicate.isNotNullish(workspaceId) && String.isNonEmpty(workspaceId)
        ? { 'WWW-Authenticate': unauthorizedChallenge(actor.requestUrl, workspaceId) }
        : undefined
    return HttpServerResponse.jsonUnsafe({ error: message }, { status, headers })
  })

export const authMiddleware = <E, R>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, E, ApiRequest | Exclude<R, ApiIdentity>> =>
  Effect.gen(function* () {
    const invocation = yield* ApiRequest
    const actor = requestActor(invocation)
    return yield* authenticate(invocation, actor).pipe(
      Effect.matchEffect({
        onFailure: (error) => authFailureResponse(invocation, actor, error),
        onSuccess: (principal) => {
          const scopes = principal.tokenScopes
          const path = new URL(actor.requestUrl).pathname
          const required = capabilityForMethod(actor.method)
          if (Predicate.isNotNullish(scopes) && !path.startsWith('/mcp/') && !tokenAllows(scopes, required)) {
            return Effect.succeed(
              HttpServerResponse.jsonUnsafe({ error: `Token lacks '${required}' scope` }, { status: HTTP_FORBIDDEN }),
            )
          }
          return handler.pipe(
            // oxlint-disable-next-line rules/no-effect-provide -- Supply the Core-authenticated identity only after the applicable request scope check.
            Effect.provideService(ApiIdentity, { actor, principal }),
          )
        },
      }),
    )
  })
