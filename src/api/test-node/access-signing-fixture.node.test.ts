import { describe, expect, test } from '@effect/vitest'

import { generateAccessSigningKeys, signTestJwt } from '#api/test/access-signing-fixture.ts'
import type { FieldEntries } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds, SECONDS_PER_HOUR } from '#contracts/time.ts'
import { verifyJwtPayload } from '#services/authentication.ts'
import { runTestEffect } from '#tests/run-effect.ts'

const claims = { issuer: 'https://fixture.example.test', audience: 'fixture-audience' }
const email = 'fixture@example.test'

const signedClaims = (expiration: number): FieldEntries => [
  ['iss', claims.issuer],
  ['aud', claims.audience],
  ['email', email],
  ['exp', expiration],
]

const verify = async (jwt: string, jwk: JsonWebKey): Promise<{ email: string } | undefined> =>
  runTestEffect(verifyJwtPayload(jwt, [jwk], claims))

describe('native Access test issuer', () => {
  test('publishes distinct RSA keys and signs real RS256 JWTs even with a deliberately incorrect header', async () => {
    const original = await generateAccessSigningKeys()
    const rotated = await generateAccessSigningKeys()

    expect(original.publicJwk).toMatchObject({ kty: 'RSA', e: 'AQAB', alg: 'RS256', key_ops: ['verify'] })
    expect(rotated.publicJwk.n).not.toBe(original.publicJwk.n)

    const payload = signedClaims(currentEpochSeconds() + SECONDS_PER_HOUR)
    const jwt = await signTestJwt(original.privateKey, payload)

    await expect(verify(jwt, original.publicJwk)).resolves.toStrictEqual({ email })
    await expect(verify(jwt, rotated.publicJwk)).resolves.toBeUndefined()

    const mislabeled = await signTestJwt(original.privateKey, payload, 'HS256')

    await expect(verify(mislabeled, original.publicJwk)).resolves.toBeUndefined()
  })
})
