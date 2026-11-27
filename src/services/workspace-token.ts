import { encodeHexBytes } from '#contracts/hex.ts'
import { sha256Hex } from '#contracts/sha256.ts'

const WORKSPACE_TOKEN_BYTES = 32

export const issueWorkspaceToken = async function issueWorkspaceToken(): Promise<{ token: string; hash: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(WORKSPACE_TOKEN_BYTES))
  const token = `pk_${encodeHexBytes(bytes)}`
  return { token, hash: await sha256Hex(token) }
}
