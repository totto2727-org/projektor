import type { AuthRequest } from '@cloudflare/workers-oauth-provider'
import { Effect, Layer, Option, Schema, String } from 'effect'
import { Mac, SecureRandom } from 'effect/crypto'
import type { CryptoError } from 'effect/crypto'

import { currentEpochSeconds } from '#contracts/time.ts'

/*
 * PROJ-656: the value that carries an authorization request across the consent screen.
 *
 * The consent POST needs CSRF protection, and it needs the authorization request it is
 * approving to be exactly the one that was displayed. A hidden field holding the raw
 * query string gives neither: an attacker's page can POST a form to another origin, so
 * without a bound secret a cross-site request would silently mint a grant on the
 * victim's session for the attacker's client — and without integrity, a tampered field
 * would consent to a different client or a wider scope than the screen showed.
 *
 * So the whole displayed decision is serialised and signed. Verification re-checks the
 * signature, the expiry, and that the session presenting it is the same session it was
 * issued to. Nothing here is secret — it is integrity and origin-binding, not
 * confidentiality — so the payload is plain base64url, not encrypted.
 */

const DECODED_BYTE_INDEX = 0
const BASE64_QUANTUM_WIDTH = 4
const CONSENT_TTL_SECS = 600

const StringList = Schema.mutable(Schema.Array(Schema.String))
const AuthRequestSchema = Schema.Struct({
  responseType: Schema.String,
  clientId: Schema.String,
  redirectUri: Schema.String,
  scope: StringList,
  state: Schema.String,
  codeChallenge: Schema.optionalKey(Schema.String),
  codeChallengeMethod: Schema.optionalKey(Schema.String),
  resource: Schema.optionalKey(Schema.Union([Schema.String, StringList])),
  issuer: Schema.optionalKey(Schema.String),
}) satisfies Schema.Schema<AuthRequest>
const ConsentPayloadSchema = Schema.Struct({
  userId: Schema.String,
  workspaceId: Schema.String,
  scopes: StringList,
  authRequest: AuthRequestSchema,
  exp: Schema.Finite,
})
type ConsentPayload = typeof ConsentPayloadSchema.Type

const decodeConsentPayload = Schema.decodeEffect(Schema.fromJsonString(ConsentPayloadSchema))
const ConsentMac = Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))

const b64urlEncode = function b64urlEncode(bytes: Uint8Array): string {
  const binary = bytes.reduce((text, byte) => text + globalThis.String.fromCodePoint(byte), '')
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
}

const b64urlDecode = function b64urlDecode(value: string): Uint8Array<ArrayBuffer> {
  const paddingLength = (BASE64_QUANTUM_WIDTH - (value.length % BASE64_QUANTUM_WIDTH)) % BASE64_QUANTUM_WIDTH
  const padded = value.replaceAll('-', '+').replaceAll('_', '/') + String.takeLeft('==', paddingLength)
  return Uint8Array.from(atob(padded), (ch) => ch.codePointAt(DECODED_BYTE_INDEX) ?? Number.NaN)
}

export const signConsentToken = (
  payload: Omit<ConsentPayload, 'exp'>,
  secret: string,
): Effect.Effect<string, CryptoError.CryptoError> =>
  Effect.gen(function* () {
    const encoder = new TextEncoder()
    const full = { ...payload, exp: currentEpochSeconds() + CONSENT_TTL_SECS }
    const body = b64urlEncode(encoder.encode(JSON.stringify(full)))
    const mac = yield* Mac.Mac
    const key = yield* Mac.key(Mac.hmacSha256, encoder.encode(secret))
    const tag = yield* mac.sign(key, encoder.encode(body))
    return `${body}.${b64urlEncode(tag)}`
  }).pipe(Effect.provide(ConsentMac))

/**
 * Returns the payload, or none for anything that is not a live, intact, own-session token.
 *
 * @param {string} token The signed consent field received from the form.
 * @param {string} userId The authenticated user who submitted the form.
 * @param {string} secret The server secret used to verify the signature.
 * @returns {Effect.Effect<Option.Option<ConsentPayload>>} The verified consent payload, or none if any check fails.
 */
export const verifyConsentToken = (
  token: string,
  userId: string,
  secret: string,
): Effect.Effect<Option.Option<ConsentPayload>> =>
  Effect.gen(function* () {
    const [body, sig] = token.split('.')
    if (!body || !sig) {
      return Option.none()
    }

    const encoder = new TextEncoder()
    const mac = yield* Mac.Mac
    const key = yield* Mac.key(Mac.hmacSha256, encoder.encode(secret))
    const tag = yield* Effect.try(() => b64urlDecode(sig))
    const valid = yield* mac.verify(key, tag, encoder.encode(body))
    if (!valid) {
      return Option.none()
    }

    const json = yield* Effect.try(() => new TextDecoder().decode(b64urlDecode(body)))
    const payload = yield* decodeConsentPayload(json)
    // A live token is only valid in the session it was issued to.
    return payload.exp < currentEpochSeconds() || payload.userId !== userId ? Option.none() : Option.some(payload)
  }).pipe(Effect.orElseSucceed(Option.none), Effect.provide(ConsentMac))
