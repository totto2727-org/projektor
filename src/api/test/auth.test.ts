import { beforeAll, describe, expect, test } from 'vite-plus/test'

import { currentEpochSeconds } from '#contracts/time.ts'
import { verifyJwtPayload } from '#services/authentication.ts'

import { generateAccessSigningKeys, signTestJwt } from './access-signing-fixture.ts'
import { authHeaders, seedFixture, seedToken } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { ErrorMessageResponse, readNativeJson } from './response-json.ts'

// PROJ-79 §1: Token expiry
// ---------------------------------------------------------------------------

// Generate RSA key pair once for the whole describe block
const TEST_AUDIENCE = 'test-audience-abc'
const TEST_ISSUER = 'https://test.cloudflareaccess.com'
const TEST_EMAIL = 'cf-user@example.com'

interface SigningKeys {
  privateKey: CryptoKey
  publicJwk: JsonWebKey
}
const keys = Promise.withResolvers<SigningKeys>()

const verifyWrongIssuer = async (): ReturnType<typeof verifyJwtPayload> => {
  const { privateKey, publicJwk } = await keys.promise
  const now = currentEpochSeconds()
  const jwt = await signTestJwt(privateKey, [
    ['exp', now + 3600],
    ['aud', TEST_AUDIENCE],
    ['iss', 'https://evil.com'],
    ['email', TEST_EMAIL],
  ])

  return verifyJwtPayload(jwt, [publicJwk], TEST_AUDIENCE, TEST_ISSUER)
}

const verifyCorruptSignature = async (): ReturnType<typeof verifyJwtPayload> => {
  const { privateKey, publicJwk } = await keys.promise
  const now = currentEpochSeconds()
  const validJwt = await signTestJwt(privateKey, [
    ['exp', now + 3600],
    ['aud', TEST_AUDIENCE],
    ['iss', TEST_ISSUER],
    ['email', TEST_EMAIL],
  ])
  const parts = validJwt.split('.')
  // Corrupt the signature by appending a char
  const corruptJwt = `${parts[0]}.${parts[1]}.${parts[2]}X`

  return verifyJwtPayload(corruptJwt, [publicJwk], TEST_AUDIENCE, TEST_ISSUER)
}

const verifyMissingVerificationKey = async (): ReturnType<typeof verifyJwtPayload> => {
  const { privateKey } = await keys.promise
  const now = currentEpochSeconds()
  const jwt = await signTestJwt(privateKey, [
    ['exp', now + 3600],
    ['aud', TEST_AUDIENCE],
    ['iss', TEST_ISSUER],
    ['email', TEST_EMAIL],
  ])

  // Pass an empty keyset — no keys to verify against
  return verifyJwtPayload(jwt, [], TEST_AUDIENCE, TEST_ISSUER)
}

const verifyMislabeledAlgorithm = async (): ReturnType<typeof verifyJwtPayload> => {
  const { privateKey, publicJwk } = await keys.promise
  // Manually craft a JWT with alg: HS256 to bypass the alg check
  const now = currentEpochSeconds()
  const jwt = await signTestJwt(
    privateKey,
    [
      ['exp', now + 3600],
      ['aud', TEST_AUDIENCE],
      ['iss', TEST_ISSUER],
      ['email', TEST_EMAIL],
    ],
    'HS256',
  )

  return verifyJwtPayload(jwt, [publicJwk], TEST_AUDIENCE, TEST_ISSUER)
}

const verifyMissingExpiration = async (): ReturnType<typeof verifyJwtPayload> => {
  const { privateKey, publicJwk } = await keys.promise
  const jwt = await signTestJwt(privateKey, [
    ['aud', TEST_AUDIENCE],
    ['iss', TEST_ISSUER],
    ['email', TEST_EMAIL],
  ])
  return verifyJwtPayload(jwt, [publicJwk], TEST_AUDIENCE, TEST_ISSUER)
}

const verifyMissingEmail = async (): ReturnType<typeof verifyJwtPayload> => {
  const { privateKey, publicJwk } = await keys.promise
  const jwt = await signTestJwt(privateKey, [
    ['exp', currentEpochSeconds() + 3600],
    ['aud', TEST_AUDIENCE],
    ['iss', TEST_ISSUER],
    ['common_name', 'svc-token.access'],
  ])
  return verifyJwtPayload(jwt, [publicJwk], TEST_AUDIENCE, TEST_ISSUER)
}

const verifyExpiredClaims = async (): ReturnType<typeof verifyJwtPayload> => {
  const { privateKey, publicJwk } = await keys.promise
  const jwt = await signTestJwt(privateKey, [
    ['exp', currentEpochSeconds() - 5],
    ['aud', TEST_AUDIENCE],
    ['iss', TEST_ISSUER],
    ['email', TEST_EMAIL],
  ])
  return verifyJwtPayload(jwt, [publicJwk], TEST_AUDIENCE, TEST_ISSUER)
}

const verifyForeignAudience = async (): ReturnType<typeof verifyJwtPayload> => {
  const { privateKey, publicJwk } = await keys.promise
  const jwt = await signTestJwt(privateKey, [
    ['exp', currentEpochSeconds() + 3600],
    ['aud', ['someone-else']],
    ['iss', TEST_ISSUER],
    ['email', TEST_EMAIL],
  ])
  return verifyJwtPayload(jwt, [publicJwk], TEST_AUDIENCE, TEST_ISSUER)
}

const verifyNonNumericExpiration = async (): ReturnType<typeof verifyJwtPayload> => {
  const { privateKey, publicJwk } = await keys.promise
  const jwt = await signTestJwt(privateKey, [
    ['exp', '9999999999'],
    ['aud', TEST_AUDIENCE],
    ['iss', TEST_ISSUER],
    ['email', TEST_EMAIL],
  ])
  return verifyJwtPayload(jwt, [publicJwk], TEST_AUDIENCE, TEST_ISSUER)
}

describe('covers PROJ-79: token expiry', () => {
  test('expired api_token (expires_at < now) returns 401', async () => {
    const fixture = await seedFixture()
    // Seed a second token for the same user/workspace that is already expired
    const expiredToken = await seedToken(fixture.workspace.id, fixture.user.id, {
      // 1 minute ago
      expiresAt: currentEpochSeconds() - 60,
    })

    const res = await fetchNativeApi('http://localhost/api/issues', {
      headers: authHeaders(expiredToken, fixture.workspace.slug),
    })
    expect(res.status).toBe(401)
    const body = await readNativeJson(res, ErrorMessageResponse)
    expect(body.error).toMatch(/expired/iu)
  })

  test('non-expired api_token is accepted', async () => {
    const fixture = await seedFixture()
    // Token that expires in the future
    const futureToken = await seedToken(fixture.workspace.id, fixture.user.id, {
      expiresAt: currentEpochSeconds() + 3600,
    })

    const res = await fetchNativeApi('http://localhost/api/issues', {
      headers: authHeaders(futureToken, fixture.workspace.slug),
    })
    expect(res.status).toBe(200)
  })

  test('api_token with no expires_at never expires', async () => {
    // The seedFixture helper uses seedToken without expiresAt
    const fixture = await seedFixture()
    const res = await fetchNativeApi('http://localhost/api/issues', {
      headers: authHeaders(fixture.token, fixture.workspace.slug),
    })
    expect(res.status).toBe(200)
  })
})

// ---------------------------------------------------------------------------
// PROJ-79 §2: CF Access JWT — verifyJwtPayload (injectable keys, no network)
// ---------------------------------------------------------------------------

describe('covers PROJ-79: CF Access JWT verification (verifyJwtPayload unit tests)', () => {
  beforeAll(async () => {
    keys.resolve(await generateAccessSigningKeys())
  })

  test('valid signed JWT with correct audience and issuer is accepted', async () => {
    const { privateKey, publicJwk } = await keys.promise
    const now = currentEpochSeconds()
    const jwt = await signTestJwt(privateKey, [
      ['exp', now + 3600],
      ['aud', TEST_AUDIENCE],
      ['iss', TEST_ISSUER],
      ['email', TEST_EMAIL],
    ])

    const result = await verifyJwtPayload(jwt, [publicJwk], TEST_AUDIENCE, TEST_ISSUER)
    expect(result).toBeDefined()
    expect(result?.email).toBe(TEST_EMAIL)
  })

  test('expired JWT (exp < now) is rejected', async () => {
    const { privateKey, publicJwk } = await keys.promise
    const now = currentEpochSeconds()
    const jwt = await signTestJwt(privateKey, [
      // Already expired
      ['exp', now - 10],
      ['aud', TEST_AUDIENCE],
      ['iss', TEST_ISSUER],
      ['email', TEST_EMAIL],
    ])

    const result = await verifyJwtPayload(jwt, [publicJwk], TEST_AUDIENCE, TEST_ISSUER)
    expect(result).toBeUndefined()
  })

  test('covers JWT with wrong audience is rejected', async () => {
    const { privateKey, publicJwk } = await keys.promise
    const now = currentEpochSeconds()
    const jwt = await signTestJwt(privateKey, [
      ['exp', now + 3600],
      ['aud', 'wrong-audience'],
      ['iss', TEST_ISSUER],
      ['email', TEST_EMAIL],
    ])

    const result = await verifyJwtPayload(jwt, [publicJwk], TEST_AUDIENCE, TEST_ISSUER)
    expect(result).toBeUndefined()
  })

  test('covers JWT with wrong issuer is rejected', async () => {
    await expect(verifyWrongIssuer()).resolves.toBeUndefined()
  })

  test('covers JWT with wrong signature (corrupt last segment) is rejected', async () => {
    await expect(verifyCorruptSignature()).resolves.toBeUndefined()
  })

  test('covers JWT with no matching key in the keyset is rejected', async () => {
    await expect(verifyMissingVerificationKey()).resolves.toBeUndefined()
  })

  test('malformed JWT (wrong number of segments) is rejected', async () => {
    const { publicJwk } = await keys.promise
    const result = await verifyJwtPayload('only.two', [publicJwk], TEST_AUDIENCE, TEST_ISSUER)
    expect(result).toBeUndefined()
  })

  test('covers JWT with non-RS256 algorithm header is rejected', async () => {
    await expect(verifyMislabeledAlgorithm()).resolves.toBeUndefined()
  })

  // PROJ-879: the payload is schema-validated, not cast.
  describe('covers PROJ-879: payload validation', () => {
    test('missing exp is rejected (previously never expired)', async () => {
      await expect(verifyMissingExpiration()).resolves.toBeUndefined()
    })

    test('missing email (Access service-token JWT) is rejected, not a crash', async () => {
      await expect(verifyMissingEmail()).resolves.toBeUndefined()
    })

    test('expired is rejected', async () => {
      await expect(verifyExpiredClaims()).resolves.toBeUndefined()
    })

    test('wrong aud is rejected', async () => {
      await expect(verifyForeignAudience()).resolves.toBeUndefined()
    })

    test('exp of the wrong type is rejected', async () => {
      await expect(verifyNonNumericExpiration()).resolves.toBeUndefined()
    })
  })
})
