import { BrowserCrypto } from '@effect/platform-browser'
import { Effect } from 'effect'
import { Digest, KeyFormat, Signature } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import type { FieldEntries } from '#contracts/ordered-fields.ts'
import { runTestEffect } from '#tests/run-effect.ts'

const accessRsa = Signature.rsaPkcs1v15({ hash: Digest.sha256, modulusLength: 2048 })

export type AccessSigningKey = Signature.PrivateKey<Signature.RsaPkcs1v15>

export interface AccessSigningKeys {
  privateKey: AccessSigningKey
  publicJwk: JsonWebKey
}

const makeAccessSigningKeys = Effect.fn('makeAccessSigningKeys')(function* () {
  const signer = yield* Signature.Signature
  const { privateKey, publicKey } = yield* signer.generateKeyPair(accessRsa)
  const jwk = yield* KeyFormat.encode(KeyFormat.jwk, publicKey)
  const publicJwk: JsonWebKey = { ...jwk, alg: 'RS256', ext: true, key_ops: ['verify'] }
  return { privateKey, publicJwk }
}, Effect.provide(BrowserCrypto.layerSignature))

export const generateAccessSigningKeys = async (): Promise<AccessSigningKeys> => runTestEffect(makeAccessSigningKeys())

export const encodeJwtPart = function encodeJwtPart(fields: FieldEntries): string {
  const ordered = fieldsInOrder(fields)
  return Base64Url.encode(JSON.stringify(ordered))
}

export const signTestJwt = async function signTestJwt(
  privateKey: AccessSigningKey,
  payload: FieldEntries,
  headerAlgorithm = 'RS256',
): Promise<string> {
  const header = encodeJwtPart([
    ['alg', headerAlgorithm],
    ['typ', 'JWT'],
  ])
  const body = encodeJwtPart(payload)
  const input = new TextEncoder().encode(`${header}.${body}`)
  const sign = Signature.Signature.use((signer) => signer.sign(privateKey, input))
  const sig = await runTestEffect(Effect.provide(sign, BrowserCrypto.layerSignature))
  return `${header}.${body}.${Base64Url.encode(sig)}`
}
