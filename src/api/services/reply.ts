import type { Effect, Schema } from 'effect'
import { decodeCoreReply } from 'projektor/core-client'
import type { CorePublicError } from 'projektor/core-client'

export type ApiEffect<A> = Effect.Effect<A, CorePublicError>

/**
 * The only shared adapter machinery is envelope decoding, never operation dispatch.
 *
 * @param {S} schema The expected successful RPC payload schema.
 * @param {Effect.Effect<string, E>} invocation An effect that returns the Core JSON envelope.
 * @returns {ApiEffect<S['Type']>} An effect yielding the decoded success payload or a public Core failure.
 */
export const apiReply = function apiReply<S extends Schema.Top & Readonly<{ DecodingServices: never }>, E>(
  schema: S,
  invocation: Effect.Effect<string, E>,
): ApiEffect<S['Type']> {
  return decodeCoreReply(schema, invocation)
}
