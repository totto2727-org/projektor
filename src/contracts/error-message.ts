import { Predicate } from 'effect'

export const nativeErrorMessageOr = (cause: unknown, fallback: (cause: unknown) => string): string =>
  Predicate.isError(cause) ? cause.message : fallback(cause)
