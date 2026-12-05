import type { Context } from 'hono'

import { ValidationError, validationIssues } from '#contracts/errors.ts'
import type { HonoEnv } from '#types'

/**
 * PROJ-877: the one way routes read a JSON body. `c.req.json()` throws a SyntaxError
 * on malformed input, which used to surface as a 500; this turns it into the standard
 * 400 validation shape (via serviceErrToResponse, or app.onError for calls outside a
 * route's try).
 *
 * @param {Context<HonoEnv>} httpContext The Hono request context from the adapter.
 * @returns {Promise<unknown>} The parsed body for service validation. Malformed JSON rejects with a validation error.
 */
export const jsonBody = async function jsonBody(httpContext: Context<HonoEnv>): Promise<unknown> {
  try {
    return await httpContext.req.json<unknown>()
  } catch {
    throw new ValidationError(validationIssues(['Request body must be valid JSON'], {}))
  }
}

// Object spread boxes primitive strings to expose their UTF-16 indices.
export const jsonBodyFields = async function jsonBodyFields(httpContext: Context<HonoEnv>): Promise<object> {
  return jsonBody(httpContext).then<object>(Object)
}
