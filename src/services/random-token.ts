import { SecureRandom } from 'effect/crypto'

import { encodeHexBytes } from '#contracts/hex.ts'

export const randomHexToken = function randomHexToken(byteCount: number): string {
  return encodeHexBytes(SecureRandom.randomBytesUnsafe(byteCount))
}
