import { ValidationError, validationIssues } from '#contracts/errors.ts'

/**
 * PROJ-877: malformed JSON is a public validation failure instead of a server error.
 *
 * @param {Request} request The original request, with an unread body.
 * @returns {Promise<unknown>} The parsed body for service validation. Malformed JSON rejects with a validation error.
 */
export const jsonBody = async function jsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json<unknown>()
  } catch {
    throw new ValidationError(validationIssues(['Request body must be valid JSON'], {}))
  }
}

// Object spread boxes primitive strings to expose their UTF-16 indices.
export const jsonBodyFields = async function jsonBodyFields(request: Request): Promise<object> {
  return jsonBody(request).then<object>(Object)
}
