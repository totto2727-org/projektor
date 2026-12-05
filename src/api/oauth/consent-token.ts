import type { AuthRequest } from '@cloudflare/workers-oauth-provider'
import { Result, String } from 'effect'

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

export interface ConsentPayload {
  /** The user the token was issued to. A different session cannot spend it. */
  userId: string
  workspaceId: string
  scopes: string[]
  authRequest: AuthRequest
  exp: number
}

const b64urlEncode = function b64urlEncode(bytes: Uint8Array): string {
  const binary = bytes.reduce((text, byte) => text + globalThis.String.fromCodePoint(byte), '')
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
}

const b64urlDecode = function b64urlDecode(value: string): Uint8Array<ArrayBuffer> {
  const paddingLength = (BASE64_QUANTUM_WIDTH - (value.length % BASE64_QUANTUM_WIDTH)) % BASE64_QUANTUM_WIDTH
  const padded = value.replaceAll('-', '+').replaceAll('_', '/') + String.takeLeft('==', paddingLength)
  return Uint8Array.from(atob(padded), (ch) => ch.codePointAt(DECODED_BYTE_INDEX) ?? Number.NaN)
}

const hmacKey = async function hmacKey(secret: string): Promise<CryptoKey> {
  // oxlint-disable-next-line rules/no-raw-crypto -- The Worker imports the shared consent secret as a non-extractable HMAC-SHA-256 key for issuance and verification.
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ])
}

export const signConsentToken = async function signConsentToken(
  payload: Omit<ConsentPayload, 'exp'>,
  secret: string,
): Promise<string> {
  const full: ConsentPayload = {
    ...payload,
    exp: currentEpochSeconds() + CONSENT_TTL_SECS,
  }
  const body = b64urlEncode(new TextEncoder().encode(JSON.stringify(full)))
  // oxlint-disable-next-line rules/no-raw-crypto -- Sign the encoded body bytes with the same HMAC format already issued to consent forms.
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), new TextEncoder().encode(body))
  return `${body}.${b64urlEncode(new Uint8Array(sig))}`
}

/**
 * Returns the payload, or undefined for anything that is not a live, intact, own-session token.
 *
 * @param {string} token The signed consent field received from the form.
 * @param {string} userId The authenticated user who submitted the form.
 * @param {string} secret The server secret used to verify the signature.
 * @returns {Promise<ConsentPayload | undefined>} The verified consent payload, or undefined if any check fails.
 */
export const verifyConsentToken = async function verifyConsentToken(
  token: string,
  userId: string,
  secret: string,
): Promise<ConsentPayload | undefined> {
  const [body, sig] = token.split('.')
  if (!body || !sig) {
    return undefined
  }

  try {
    // oxlint-disable-next-line rules/no-raw-crypto -- Native HMAC verification authenticates the original encoded bytes before the JSON is decoded.
    const valid = await crypto.subtle.verify(
      'HMAC',
      await hmacKey(secret),
      b64urlDecode(sig),
      new TextEncoder().encode(body),
    )
    if (!valid) {
      return undefined
    }
  } catch {
    return undefined
  }

  const decoded = Result.try(() => {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- Issuance signs this JSON shape; historical signed forms are checked below for expiry and session without revalidating AuthRequest.
    const payload: ConsentPayload = JSON.parse(new TextDecoder().decode(b64urlDecode(body)))
    return payload
  })
  if (Result.isFailure(decoded)) {
    return undefined
  }
  const payload = decoded.success
  // The signature proves the payload is ours; this proves it is *this* session's.
  // Without it a token phished from one user could be replayed by another.
  if (payload.exp < currentEpochSeconds() || payload.userId !== userId) {
    return undefined
  }
  return payload
}
