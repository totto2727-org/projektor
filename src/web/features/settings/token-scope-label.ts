export const formatTokenScopes = function formatTokenScopes(scopes: Readonly<string[]>): string {
  if (scopes.includes('*')) {
    return 'Full access (*)'
  }
  if (scopes.includes('write')) {
    return 'Read + Write'
  }
  if (scopes.includes('read')) {
    return 'Read-only'
  }
  return scopes.join(', ') || '–'
}
