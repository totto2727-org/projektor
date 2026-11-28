import { Crypto, Effect } from 'effect'

import { encodeHexBytes } from '#contracts/hex.ts'

const WORKSPACE_TOKEN_BYTES = 32

export const issueWorkspaceToken = Effect.fn('issueWorkspaceToken')(function* () {
  const cryptoService = yield* Crypto.Crypto
  const token = `pk_${encodeHexBytes(yield* cryptoService.randomBytes(WORKSPACE_TOKEN_BYTES))}`
  const digest = yield* cryptoService.digest('SHA-256', new TextEncoder().encode(token))
  return { token, hash: encodeHexBytes(digest) }
})
