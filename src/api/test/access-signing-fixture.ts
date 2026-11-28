import type { FieldEntries } from '#contracts/ordered-fields.ts'

import { stringifyOrderedFields } from './native-fetch.ts'

// oxlint-disable-next-line eslint/no-magic-numbers -- Web Crypto takes the standard RSA exponent 65537 as unsigned big-endian octets.
const RSA_F4_BIG_ENDIAN = [1, 0, 1] as const

export const generateAccessSigningKeys = async function generateAccessSigningKeys(): Promise<{
  privateKey: CryptoKey
  publicJwk: JsonWebKey
}> {
  // oxlint-disable-next-line rules/no-raw-crypto -- Each Access issuer needs a distinct extractable RSA pair for signing and publishing its JWKS.
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array(RSA_F4_BIG_ENDIAN),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )
  // oxlint-disable-next-line rules/no-raw-crypto -- The verifier receives the public JWK through KV or HTTP while the test issuer retains the private key.
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
  return { privateKey: pair.privateKey, publicJwk }
}

export const b64urlEncode = function b64urlEncode(bytes: Uint8Array): string {
  return btoa(globalThis.String.fromCodePoint(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

export const encodeJwtPart = function encodeJwtPart(fields: FieldEntries): string {
  return b64urlEncode(new TextEncoder().encode(stringifyOrderedFields(fields)))
}

export const signTestJwt = async function signTestJwt(
  privateKey: CryptoKey,
  payload: FieldEntries,
  headerAlgorithm = 'RS256',
): Promise<string> {
  const header = encodeJwtPart([
    ['alg', headerAlgorithm],
    ['typ', 'JWT'],
  ])
  const body = encodeJwtPart(payload)
  const input = new TextEncoder().encode(`${header}.${body}`)
  // oxlint-disable-next-line rules/no-raw-crypto -- Worker authentication must verify a real RS256 signature, including when a test deliberately mislabels the header.
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, input)
  return `${header}.${body}.${b64urlEncode(new Uint8Array(sig))}`
}
