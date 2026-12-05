const BEARER_PREFIX = 'Bearer '

export const readBearerToken = function readBearerToken(header: string | null | undefined): string | undefined {
  return header?.startsWith(BEARER_PREFIX) === true ? header.slice(BEARER_PREFIX.length) : undefined
}
