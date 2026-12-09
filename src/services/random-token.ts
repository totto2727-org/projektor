import { Effect } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { encodeHexBytes } from '#contracts/hex.ts'

export const randomHexToken = function randomHexToken(
  byteCount: number,
): Effect.Effect<string, never, SecureRandom.SecureRandom> {
  return SecureRandom.SecureRandom.use((service) => service.randomBytes(byteCount)).pipe(Effect.map(encodeHexBytes))
}
