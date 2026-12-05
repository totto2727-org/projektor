import { ValidationError } from '#contracts/errors.ts'

/**
 * PROJ-877: malformed JSON is a public validation failure instead of a server error.
 *
 * @param {Request} request The original request, with an unread body.
 * @param {'required' | 'optional'} [presence] Whether zero bytes represent an omitted body.
 * @returns {Promise<unknown>} The parsed body for service validation. Malformed JSON rejects with a validation error.
 */
export const jsonBody = async function jsonBody(
  request: Request,
  presence: 'required' | 'optional' = 'required',
): Promise<unknown> {
  try {
    if (presence === 'optional') {
      const bytes = await request.arrayBuffer()
      if (!bytes.byteLength) {
        return undefined
      }
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
      return parsed
    }
    return await request.json<unknown>()
  } catch {
    throw new ValidationError({ formErrors: ['Request body must be valid JSON'] })
  }
}

// Object spread boxes primitive strings to expose their UTF-16 indices.
export const jsonBodyFields = async function jsonBodyFields(request: Request): Promise<object> {
  return jsonBody(request).then<object>(Object)
}
