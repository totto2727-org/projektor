import { Effect, Predicate } from 'effect'
import { Digest } from 'effect/crypto'

const FIRST_HEX_CHAR = 0
const HEX_CHARS_PER_BYTE = 2

const toBytes = (input: string | BufferSource): Uint8Array => {
  if (Predicate.isString(input)) {
    return new TextEncoder().encode(input)
  }
  return ArrayBuffer.isView(input)
    ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    : new Uint8Array(input)
}

export const sha256Hex = function sha256Hex(
  input: string | BufferSource,
  prefixBytes?: number,
): Effect.Effect<string, never, Digest.Digest> {
  return Digest.Digest.use((service) => service.digestHex(Digest.sha256, toBytes(input))).pipe(
    Effect.orDie,
    Effect.map((hex) =>
      Predicate.isNotNullish(prefixBytes) ? hex.slice(FIRST_HEX_CHAR, prefixBytes * HEX_CHARS_PER_BYTE) : hex,
    ),
  )
}
