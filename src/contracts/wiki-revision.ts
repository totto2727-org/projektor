import { Predicate } from 'effect'

export const isWikiRevisionSpecified: typeof Predicate.isNotUndefined = function isWikiRevisionSpecified(revision) {
  // oxlint-disable-next-line rules/prefer-is-nullish -- Null requires no current revision. Undefined leaves the precondition unset.
  return Predicate.isNotUndefined(revision)
}

export type WikiRevisionPrecondition =
  | { kind: 'unconditional' }
  | { kind: 'no-revision' }
  | { kind: 'matches'; revisionId: string }

// Decode a validated JSON field boundary.
export const decodeWikiRevisionPrecondition = function decodeWikiRevisionPrecondition<K extends string>(
  input: Partial<Record<K, string | null | undefined>>,
  key: K,
): WikiRevisionPrecondition {
  if (!Object.hasOwn(input, key)) {
    return { kind: 'unconditional' }
  }
  const revision = input[key]
  return Predicate.isNullish(revision) ? { kind: 'no-revision' } : { kind: 'matches', revisionId: revision }
}
