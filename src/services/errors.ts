import { Data, Effect, Predicate } from 'effect'

import { asciiCaseInsensitivePattern } from '#contracts/ascii-case.ts'

/** Query failures contain no HTTP, app authorization or presentation semantics. */
export class DataQueryError extends Data.TaggedError('DataQueryError')<
  Readonly<{
    cause: unknown
    operation: string
  }>
> {}

const UNIQUE_CONSTRAINT_PATTERN = asciiCaseInsensitivePattern('unique constraint failed')

export const isUniqueConstraintError = function isUniqueConstraintError(cause: unknown): boolean {
  return Predicate.isError(cause) && UNIQUE_CONSTRAINT_PATTERN.test(cause.message)
}

/**
 * Keep D1 I/O deferred until the caller executes the Effect.
 *
 * @param {string} operation The operation name attached to query failures.
 * @param {() => PromiseLike<A>} query The deferred storage query.
 * @returns {Effect.Effect<A, DataQueryError>} The result or its named query failure.
 */
export const queryEffect = function queryEffect<A>(
  operation: string,
  query: () => PromiseLike<A>,
): Effect.Effect<A, DataQueryError> {
  return Effect.tryPromise({
    catch: (cause) => new DataQueryError({ cause, operation }),
    try: async () => query(),
  })
}
