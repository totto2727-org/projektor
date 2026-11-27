import { encodeHexBytes } from '#contracts/hex.ts'

export const randomHexToken = function randomHexToken(byteCount: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteCount))
  return encodeHexBytes(bytes)
}
