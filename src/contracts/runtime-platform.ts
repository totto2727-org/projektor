import { Layer } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { FetchHttpClient } from 'effect/http'

export const corePlatformLayer = Signature.layerWebCrypto.pipe(
  // oxlint-disable-next-line rules/no-effect-provide -- Compose the Core host's signature implementation with its Web Crypto random source.
  Layer.provideMerge(SecureRandom.layerWebCrypto),
  // oxlint-disable-next-line rules/no-effect-provide -- Compose the Core host's Web Crypto digest implementation.
  Layer.provideMerge(Digest.layerWebCrypto),
  // oxlint-disable-next-line rules/no-effect-provide -- Compose the Core host's Fetch HTTP client.
  Layer.provideMerge(FetchHttpClient.layer),
)

export type CorePlatformServices = Layer.Success<typeof corePlatformLayer>
