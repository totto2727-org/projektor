import { encodeHexBytes } from '#contracts/hex.ts'

export const randomHexToken = function randomHexToken(byteCount: number): string {
  // oxlint-disable-next-line rules/no-raw-crypto -- Share-token issuance returns secure bytes synchronously and propagates getRandomValues quota errors.
  const bytes = crypto.getRandomValues(new Uint8Array(byteCount))
  return encodeHexBytes(bytes)
}
