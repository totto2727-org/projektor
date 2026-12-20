import { Layer } from 'effect'
import { Digest, Mac, SecureRandom } from 'effect/crypto'

export const apiCryptoLayer = Mac.layerWebCrypto.pipe(
  // oxlint-disable-next-line rules/no-effect-provide -- Compose the API Worker's HMAC implementation with its Web Crypto random source.
  Layer.provide(SecureRandom.layerWebCrypto),
  // oxlint-disable-next-line rules/no-effect-provide -- Compose the API Worker's Web Crypto digest implementation.
  Layer.provideMerge(Digest.layerWebCrypto),
)
