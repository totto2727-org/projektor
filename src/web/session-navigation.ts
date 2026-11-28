import { Array, Effect, Predicate, Schema, Stream, String } from 'effect'
import { HttpServerRequest, HttpServerResponse, UrlParams } from 'effect/http'

import { HTTP_BAD_REQUEST } from '#contracts/http-status.ts'

import { ApiError, checkSameOriginMutation } from './server/server-context.ts'

const MAX_SESSION_FORM_BYTES = 8192
const INITIAL_SESSION_FORM_SIZE_BYTES = 0

const FlatFormFields = Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Array(Schema.String)]))
const SessionForm = Schema.Struct({
  action: Schema.Literals(['login', 'logout']),
  redirect_url: Schema.optional(Schema.String),
})

const decodeSessionForm = Schema.decodeEffect(FlatFormFields.pipe(Schema.decodeTo(SessionForm)))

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
export const sessionNavigation = function sessionNavigation(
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
    // The Web adapter's text/form accessors do not enforce MaxBodySize in rc.116.
    const text = yield* incoming.stream.pipe(
      Stream.mapAccumEffect(
        () => INITIAL_SESSION_FORM_SIZE_BYTES,
        (size, chunk) => {
          const next = size + chunk.byteLength
          return next > MAX_SESSION_FORM_BYTES
            ? Effect.fail(
                new ApiError({
                  kind: 'request',
                  status: HTTP_BAD_REQUEST,
                  message: 'The session navigation form is too large.',
                }),
              )
            : Effect.succeed([next, [chunk]] as const)
        },
      ),
      Stream.decodeText(),
      Stream.mkString,
      Effect.mapError(
        () => new ApiError({ kind: 'request', status: HTTP_BAD_REQUEST, message: 'Invalid session navigation form.' }),
      ),
    )
    const params = UrlParams.fromInput(new URLSearchParams(text))
    const form = yield* decodeSessionForm(UrlParams.toRecord(params)).pipe(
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
