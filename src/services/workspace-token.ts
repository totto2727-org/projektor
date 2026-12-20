import { Effect } from 'effect'
import { Digest, SecureRandom } from 'effect/crypto'

import { encodeHexBytes } from '#contracts/hex.ts'

const WORKSPACE_TOKEN_BYTES = 32

export const issueWorkspaceToken = Effect.fn('issueWorkspaceToken')(function* () {
  const random = yield* SecureRandom.SecureRandom
  const digest = yield* Digest.Digest
  const token = `pk_${encodeHexBytes(yield* random.randomBytes(WORKSPACE_TOKEN_BYTES))}`
  const hash = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(token))
  return { token, hash }
})
