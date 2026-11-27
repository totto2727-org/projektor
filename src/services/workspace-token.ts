import { sha256Hex } from '#contracts/sha256.ts'

import { randomHexToken } from './random-token.ts'

const WORKSPACE_TOKEN_BYTES = 32

export const issueWorkspaceToken = async function issueWorkspaceToken(): Promise<{ token: string; hash: string }> {
  const token = `pk_${randomHexToken(WORKSPACE_TOKEN_BYTES)}`
  return { token, hash: await sha256Hex(token) }
}
