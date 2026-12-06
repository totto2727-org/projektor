import { Layer } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { FetchHttpClient } from 'effect/http'

// oxlint-disable-next-line rules/no-effect-provide -- Compose the Core host's signature implementation with its Web Crypto random source.
const coreCryptoLayer = Signature.layerWebCrypto.pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))

export const corePlatformLayer = Layer.mergeAll(coreCryptoLayer, Digest.layerWebCrypto, FetchHttpClient.layer)

export type CorePlatformServices = Layer.Success<typeof corePlatformLayer>
