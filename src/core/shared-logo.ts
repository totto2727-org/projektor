import { Effect, identity, Predicate } from 'effect'

import { getSharedLogo } from '#commands/share.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { HTTP_BAD_REQUEST, HTTP_INTERNAL_SERVER_ERROR, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { safeDecodeURIComponent } from '#contracts/urls.ts'

import { coreFailure, CorePublicError } from './contract.ts'
import { publicDomainFailure } from './domain-errors.ts'
import type { CoreEnvironment } from './environment.ts'
import { logoResponse } from './files.ts'

const shareLogoErrorResponse = (error: unknown): Response => {
  const selected = publicDomainFailure(error)
  const problem =
    selected instanceof CorePublicError
      ? selected
      : coreFailure(HTTP_INTERNAL_SERVER_ERROR, 'An unexpected error occurred.')
  if (!(selected instanceof CorePublicError)) {
    hostDiagnostics.error('[core]', { operation: 'shareLogo', occurrenceId: problem.occurrenceId, cause: error })
  }
  return Response.json(
    { error: problem.message, occurrenceId: problem.occurrenceId },
    { headers: { 'cache-control': 'private, no-store' }, status: problem.status },
  )
}

/**
 * Public share tokens are authorized by the domain operation, never by browser claims.
 *
 * @param {Request} request The internal fetch request with the share token in its path.
 * @param {CoreEnvironment} env The Core bindings for the shared issue record and logo storage.
 * @returns {Effect.Effect<Response | undefined>} A logo or public error response. An unrelated path yields undefined.
 */
export const handleSharedLogoRequest = (
  request: Request,
  env: CoreEnvironment,
): Effect.Effect<Response | undefined> => {
  const groups = /^\/share-logo\/(?<token>[^/]+)$/u.exec(new URL(request.url).pathname)?.groups
  if (!groups) {
    return Effect.undefined
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return Effect.succeed(new Response(undefined, { headers: { allow: 'GET, HEAD' }, status: 405 }))
  }
  return Effect.gen(function* () {
    const token = safeDecodeURIComponent(groups.token)
    if (Predicate.isNullish(token)) {
      return yield* Effect.fail(coreFailure(HTTP_BAD_REQUEST, 'Invalid logo address.'))
    }
    const object = yield* Effect.tryPromise({
      try: async () => getSharedLogo(env.DB, env.R2, token),
      catch: identity,
    })
    if (!object) {
      return yield* Effect.fail(coreFailure(HTTP_NOT_FOUND, 'No logo set'))
    }
    return yield* logoResponse(request, object, 'private, no-store')
  }).pipe(Effect.catchDefect(Effect.fail), Effect.match({ onSuccess: identity, onFailure: shareLogoErrorResponse }))
}
