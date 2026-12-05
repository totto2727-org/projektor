import { Predicate, Result } from 'effect'

export const formatTokenScopes = function formatTokenScopes(raw: string): string {
  const parsed = Result.try((): unknown => JSON.parse(raw))
  if (Result.isFailure(parsed) || !Array.isArray(parsed.success)) {
    return '–'
  }
  const { success: scopes } = parsed
  if (scopes.includes('*')) {
    return 'Full access (*)'
  }
  if (scopes.includes('write')) {
    return 'Read + Write'
  }
  if (scopes.includes('read')) {
    return 'Read-only'
  }
  return scopes.filter((value) => Predicate.isString(value)).join(', ') || '–'
}
