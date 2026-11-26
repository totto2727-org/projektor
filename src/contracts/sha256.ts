import { encodeHexBytes } from './hex.ts'

const FIRST_DIGEST_BYTE = 0

export const sha256HexPrefix = async function sha256HexPrefix(
  input: BufferSource,
  prefixBytes: number,
): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', input)
  return encodeHexBytes(new Uint8Array(digest).subarray(FIRST_DIGEST_BYTE, prefixBytes))
}
