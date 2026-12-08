import { Effect, Predicate } from 'effect'

import { encodeHexBytes } from './hex.ts'

const FIRST_DIGEST_BYTE = 0

export const sha256Hex = function sha256Hex(input: string | BufferSource, prefixBytes?: number): Effect.Effect<string> {
  return Effect.promise(async () => {
    // oxlint-disable-next-line rules/no-raw-crypto -- Accept the full Web Crypto BufferSource range, including offset views, and propagate native digest rejections to callers.
    const digest = await crypto.subtle.digest(
      'SHA-256',
      Predicate.isString(input) ? new TextEncoder().encode(input) : input,
    )
    return encodeHexBytes(new Uint8Array(digest).subarray(FIRST_DIGEST_BYTE, prefixBytes))
  })
}
