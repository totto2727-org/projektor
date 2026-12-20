import { Predicate } from 'effect'
import { HttpServerResponse } from 'effect/http'
import { CorePublicError } from 'projektor/core-client'

import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
  ValidationError,
} from '#contracts/errors.ts'
import {
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_FORBIDDEN,
  HTTP_NOT_FOUND,
  HTTP_PAYLOAD_TOO_LARGE,
  HTTP_UNSUPPORTED_MEDIA_TYPE,
} from '#contracts/http-status.ts'

export const serviceErrToResponse = function serviceErrToResponse(err: unknown): HttpServerResponse.HttpServerResponse {
  if (err instanceof CorePublicError) {
    const error = err.kind === 'validation' && Predicate.isNotNullish(err.details) ? err.details : err.message
    return HttpServerResponse.jsonUnsafe(
      { error, ...(err.kind === 'validation' ? undefined : err.details) },
      {
        status: err.status,
        headers: Predicate.isNotNullish(err.retryAfter) ? { 'Retry-After': String(err.retryAfter) } : undefined,
      },
    )
  }
  if (err instanceof ValidationError) {
    return HttpServerResponse.jsonUnsafe({ error: err.issues }, { status: HTTP_BAD_REQUEST })
  }
  if (err instanceof NotFoundError) {
    /*
     * PROJ-490: structured not-found details (e.g. patch_wiki_page's currentHeadings)
     * are spread alongside `error`, same convention as ConflictError below.
     */
    return HttpServerResponse.jsonUnsafe({ error: err.message, ...err.details }, { status: HTTP_NOT_FOUND })
  }
  if (err instanceof ForbiddenError) {
    return HttpServerResponse.jsonUnsafe({ error: err.message }, { status: HTTP_FORBIDDEN })
  }
  if (err instanceof ConflictError) {
    /*
     * PROJ-484: structured conflicts (e.g. wiki's currentRevisionId + diff) are
     * spread alongside `error` so REST callers get them as plain top-level fields.
     */
    return HttpServerResponse.jsonUnsafe({ error: err.message, ...err.details }, { status: HTTP_CONFLICT })
  }
  if (err instanceof PayloadTooLargeError) {
    return HttpServerResponse.jsonUnsafe({ error: err.message }, { status: HTTP_PAYLOAD_TOO_LARGE })
  }
  if (err instanceof UnsupportedMediaTypeError) {
    return HttpServerResponse.jsonUnsafe({ error: err.message }, { status: HTTP_UNSUPPORTED_MEDIA_TYPE })
  }
  throw err
}
