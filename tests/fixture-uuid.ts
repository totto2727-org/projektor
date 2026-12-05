import { BrowserCrypto } from '@effect/platform-browser'
import { Effect, Schema } from 'effect'
import { SecureRandom } from 'effect/crypto'

const UUID_VERSION = 4

const uuidText = Schema.TemplateLiteral([
  Schema.String,
  '-',
  Schema.String,
  '-',
  Schema.String,
  '-',
  Schema.String,
  '-',
  Schema.String,
]).check(Schema.isUUID(UUID_VERSION))

const decodeUuid = Schema.decodeEffect(Schema.String.pipe(Schema.decodeTo(uuidText)))

export const fixtureUuid = SecureRandom.SecureRandom.use((service) => service.uuidV4()).pipe(
  Effect.flatMap(decodeUuid),
  Effect.provide(BrowserCrypto.layerSecureRandom),
)
