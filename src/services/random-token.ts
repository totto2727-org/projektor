import { encodeHexBytes } from '#contracts/hex.ts'

export const randomHexToken = function randomHexToken(byteCount: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteCount))
  return encodeHexBytes(bytes)
}

export const randomUuidTokenPair = function randomUuidTokenPair(
  format: 'hyphenated' | 'compact' = 'hyphenated',
): string {
  const first = crypto.randomUUID()
  const firstPart = format === 'compact' ? first.replaceAll('-', '') : first
  const second = crypto.randomUUID()
  const secondPart = format === 'compact' ? second.replaceAll('-', '') : second
  return firstPart + secondPart
}
