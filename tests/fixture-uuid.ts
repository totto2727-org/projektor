import { BrowserCrypto } from '@effect/platform-browser'
import { Crypto, Effect, Schema } from 'effect'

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

export const fixtureUuid = Crypto.Crypto.use((service) => service.randomUUIDv4()).pipe(
  Effect.flatMap(decodeUuid),
  Effect.provide(BrowserCrypto.layer),
)
