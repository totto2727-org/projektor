import { Layer } from 'effect'
import { Mac, SecureRandom } from 'effect/crypto'

// oxlint-disable-next-line rules/no-effect-provide -- Compose the API Worker's HMAC implementation with its Web Crypto random source.
export const apiCryptoLayer = Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))
