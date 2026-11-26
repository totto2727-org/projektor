import { Predicate } from 'effect'

import { encodeHexBytes } from './hex.ts'

const FIRST_DIGEST_BYTE = 0

export const sha256Hex = async function sha256Hex(input: string | BufferSource, prefixBytes?: number): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    Predicate.isString(input) ? new TextEncoder().encode(input) : input,
  )
  return encodeHexBytes(new Uint8Array(digest).subarray(FIRST_DIGEST_BYTE, prefixBytes))
}
