import { Array, ByteSize, Effect, Predicate, Schema, String } from 'effect'
import { HttpIncomingMessage, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import { withHttpBodyBudget } from '#contracts/structured-body-budget.ts'

import { ApiError, checkSameOriginMutation } from './server/server-context.ts'

const SESSION_FORM_KIB = 8
const SESSION_FORM_BUDGET = ByteSize.kibibytes(SESSION_FORM_KIB)

const SessionForm = Schema.Struct({
  action: Schema.Literals(['login', 'logout']),
  redirect_url: Schema.optional(Schema.String),
})

const decodeSessionForm = HttpIncomingMessage.schemaBodyUrlParams(SessionForm)

const sessionRedirect = (location: string): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.redirect(location, {
    status: 303,
    headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
  })

/**
 * Native POST forms bypass Flight and discard the previous identity's JS runtime.
 *
 * @param {Request} request The native browser POST carrying the session navigation form.
 * @returns {Effect.Effect<HttpServerResponse.HttpServerResponse, ApiError>} An effect that returns the login or logout redirect or the corresponding request error.
 */
const handleSessionNavigation = function handleSessionNavigation(
  request: Request,
): Effect.Effect<HttpServerResponse.HttpServerResponse, ApiError> {
  return Effect.gen(function* () {
    const incoming = HttpServerRequest.fromWeb(request)
    if (incoming.method !== 'POST') {
      return HttpServerResponse.empty({ status: 405, headers: { allow: 'POST' } })
    }
    yield* checkSameOriginMutation(request)
    const contentType = incoming.headers['content-type']
    if (
      !Predicate.isString(contentType) ||
      Array.headNonEmpty(String.split(contentType, ';')) !== 'application/x-www-form-urlencoded'
    ) {
      return yield* new ApiError({
        kind: 'request',
        status: HTTP_BAD_REQUEST,
        message: 'A session navigation form is required.',
      })
    }
    const form = yield* decodeSessionForm(incoming).pipe(
      Effect.mapError(
        () => new ApiError({ kind: 'request', status: HTTP_BAD_REQUEST, message: 'Invalid session navigation form.' }),
      ),
    )
    if (form.action === 'logout') {
      return sessionRedirect('/cdn-cgi/access/logout')
    }
    const { origin } = new URL(request.url)
    const destination = yield* Effect.try({
      catch: () =>
        new ApiError({ kind: 'request', status: HTTP_BAD_REQUEST, message: 'A local session redirect is required.' }),
      try: () => new URL(form.redirect_url ?? '/', origin),
    })
    if (destination.origin !== origin) {
      return yield* new ApiError({
        kind: 'request',
        status: HTTP_BAD_REQUEST,
        message: 'A local session redirect is required.',
      })
    }
    const location = `/auth/login?${new URLSearchParams({ redirect_url: `${destination.pathname}${destination.search}${destination.hash}` })}`
    return sessionRedirect(location)
  })
}

const limitSessionNavigation = withHttpBodyBudget(SESSION_FORM_BUDGET)
export const sessionNavigation = (request: Request): Effect.Effect<HttpServerResponse.HttpServerResponse, ApiError> =>
  limitSessionNavigation(handleSessionNavigation(request))
