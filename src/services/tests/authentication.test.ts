import { assert, beforeAll, describe, expect, onTestFinished, test, vi } from '@effect/vitest'
import { Predicate, Effect, Function } from 'effect'
import { Base64Url } from 'effect/encoding'
import { HttpServerResponse } from 'effect/http'

import { ApiIdentity, ApiRequest } from '#api/http/request.ts'
import { authMiddleware } from '#api/middleware/auth.ts'
import { generateAccessSigningKeys, signTestJwt } from '#api/test/access-signing-fixture.ts'
import type { AccessSigningKey } from '#api/test/access-signing-fixture.ts'
import { resetProvisioningCacheForTests } from '#commands/provisioning.ts'
import { currentEpochMilliseconds, currentEpochSeconds } from '#contracts/time.ts'
import { makeApiIdentityHandlers } from '#core/api/identity-operations.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import {
  authenticateBrowser,
  BrowserAuthenticationError,
  resetAuthCachesForTests,
  verifyJwtPayload,
} from '#services/authentication.ts'
import type { BrowserAuthEnvironment, BrowserPrincipal } from '#services/authentication.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import type { ApiEnv } from '#types'
import { createTestResources, inMemoryKV } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

const issuer = 'https://team.example.test'
const audience = 'browser-audience'
// OpenSSL RS256 vector over JSON with noncanonical whitespace and property ordering.
const fixedPublicKey: JsonWebKey = {
  kty: 'RSA',
  n: 'qlgi1aIJxipdsLnmomiX22A3HPn_1x6aohzMlI29W1TvxtFTgcGdbredNhLYZGoMe01l8ne_5fTTgh8acG0CVQVB4JFrfWKzq2NrTzSoROAUPs8hN6ipFO-qnjoE4RQmUKHKVboIzxiT7A1BevB40P9pUOHQKIx6XlZ2vB42LmqUMQlI-rtxZY95mI-YFOMVul1PFVJCPGv8imVeF6H4ZCHfSPXcD17UMf3yne0CAHkpTpl5k_vLQXQj3GUfqibpmiAjvq0AIHrmCR5fLIxd5ULRdur6viN57sIlAAlYwhC7NCH-mNQct6QNiyhS3Qs4SK_8mNP_lu1yVO2DfhZh2Q',
  e: 'AQAB',
}
const fixedHeader = 'eyAia2lkIjogIm5vdC10aGUtdmFsaWQta2V5IiwgImFsZyIgOiAiUlMyNTYiIH0'
const fixedPayload =
  'eyAiZW1haWwiIDogInBlcnNvbkBleGFtcGxlLnRlc3QiLCAiaXNzIjogImh0dHBzOi8vdGVhbS5leGFtcGxlLnRlc3QiLCAiYXVkIjogWyAiYnJvd3Nlci1hdWRpZW5jZSIgXSwgImV4cCI6IDQxMDI0NDQ4MDAgfQ'
const fixedSignature =
  'mZK4oBYK578Gn0eEd1YDrmjvyKkwJINeesv9lBXi-csANd4a-I1bvYhUmY10OSDvEciqFo4kiOah7Zq2SeAYO1dlMs-uz3sq2gHtxVDojgCDqPuv2nc1IthNade161E4e0Ki5PveXmb0enYh3pIboOGEIr1glNzZxc6o-S1P3CqN9CmaUKdr3T7uz0xU1SsMNSxfFJpxJ8zbTumKQwR-xeT_WTXTpLAoTsPVhWFih_S-ZUa3n_aOZAzu-ABnFmpsAhDqHf_h1rILm-hSRwlCrDbF6YEyq7NESIYFkDX4dtY32vhVKfJS5MSC_MV0WbABrV6X78jpIi_W8wrY3CHIrA'
const runBrowserAuthentication = async (request: Request, env: BrowserAuthEnvironment): Promise<BrowserPrincipal> =>
  runTestEffect(authenticateBrowser(request, env))
const runVerification = async (jwt: string, candidates: JsonWebKey[]): Promise<{ email: string } | undefined> =>
  runTestEffect(verifyJwtPayload(jwt, candidates, { audience, issuer }))
const browser = function browser(jwt: string, cookie = false): Request<unknown, CfProperties> {
  return new Request('https://front.example.test/issues', {
    headers: cookie
      ? { cookie: `unrelated=private; CF_Authorization=${jwt}; other=value` }
      : { 'cf-access-jwt-assertion': jwt },
  })
}
const callApi = function callApi(
  request: Request,
  settings: BrowserAuthEnvironment & { PUBLIC_READ_ONLY?: string },
): Response | Promise<Response> {
  /*
   * The API sees only a native-style RPC binding. Its method runs the real Core
   * handler and returns the application's wire reply through the public SDK.
   */
  const coreEnv: CoreEnvironment = { ...createTestResources(), ...settings }
  const handlers = makeApiIdentityHandlers(Effect.succeed(coreEnv))
  const CORE = {
    apiAuthenticate: Function.flow(handlers.apiAuthenticate, runTestEffect),
  }
  const apiEnv = { CORE }

  expect(apiEnv).not.toHaveProperty('DB')
  expect(apiEnv).not.toHaveProperty('KV')

  const executionCtx = {
    props: undefined,
    waitUntil: vi.fn<ExecutionContext['waitUntil']>(),
    passThroughOnException: vi.fn<ExecutionContext['passThroughOnException']>(),
  } as unknown as ExecutionContext
  const handler = ApiIdentity.pipe(Effect.map(({ principal }) => HttpServerResponse.jsonUnsafe(principal)))
  const env = apiEnv as unknown as ApiEnv
  return runTestEffect(
    authMiddleware(handler).pipe(
      // oxlint-disable-next-line rules/no-effect-provide -- Run the middleware with the request's fixture identity bindings.
      Effect.provideService(ApiRequest, { request, env, executionCtx }),
      Effect.map(HttpServerResponse.toWeb),
    ),
  )
}

interface SigningKeys {
  pair: AccessSigningKey
  otherPair: AccessSigningKey
  key: JsonWebKey
  otherKey: JsonWebKey
  token: (overrides?: Record<string, unknown>, signingKey?: AccessSigningKey, algorithm?: string) => Promise<string>
}
interface AuthFixture extends SigningKeys {
  database: ReturnType<typeof createTestDatabase>
  env: BrowserAuthEnvironment
  cache: KVNamespace
  externalFetch: ReturnType<typeof vi.fn<typeof fetch>>
  api: (
    request: Request,
    settings?: BrowserAuthEnvironment & { PUBLIC_READ_ONLY?: string },
  ) => Response | Promise<Response>
}
const generateSigningKeys = async function generateSigningKeys(): Promise<SigningKeys> {
  const current = await generateAccessSigningKeys()
  const rotated = await generateAccessSigningKeys()
  const token = async function token(
    overrides?: Record<string, unknown>,
    signingKey = current.privateKey,
    algorithm = 'RS256',
  ): Promise<string> {
    return signTestJwt(
      signingKey,
      Object.entries({
        exp: currentEpochSeconds() + 3600,
        aud: [audience],
        iss: issuer,
        email: 'person@example.test',
        ...overrides,
      }),
      algorithm,
    )
  }
  return {
    pair: current.privateKey,
    otherPair: rotated.privateKey,
    key: current.publicJwk,
    otherKey: rotated.publicJwk,
    token,
  }
}

const simulateJwksFailure = function simulateJwksFailure(
  externalFetch: AuthFixture['externalFetch'],
  failure: string,
): void {
  if (failure === 'network') {
    // oxlint-disable-next-line rules/require-tagged-error -- Fetch rejects with TypeError when the JWKS endpoint is offline.
    externalFetch.mockRejectedValue(new TypeError('offline'))
  } else if (failure === 'status') {
    externalFetch.mockResolvedValue(new Response('Unavailable', { status: 503 }))
  } else {
    externalFetch.mockResolvedValue(Response.json({ malformed: true }))
  }
}

const createAuthFixture = async function createAuthFixture(signingKeys: SigningKeys): Promise<AuthFixture> {
  resetAuthCachesForTests()
  resetProvisioningCacheForTests()
  const database = createTestDatabase()
  onTestFinished(() => {
    vi.restoreAllMocks()
    database.close()
  })
  database.sqlite.exec("INSERT INTO workspaces(id,name,slug,created_at) VALUES ('workspace-a','Alpha','alpha',1)")
  const cache = inMemoryKV()
  await cache.put('cf-access-certs', JSON.stringify([signingKeys.key]))
  const env: BrowserAuthEnvironment = {
    DB: database.db,
    KV: cache,
    ENVIRONMENT: 'production',
    CF_ACCESS_TEAM_DOMAIN: 'team.example.test',
    CF_ACCESS_AUDIENCE: audience,
    DEFAULT_WORKSPACE_SLUG: 'alpha',
    AUTO_JOIN_ROLE: 'member',
  }
  const externalFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ keys: [signingKeys.key] }))
  const api = (
    request: Request,
    settings: BrowserAuthEnvironment & { PUBLIC_READ_ONLY?: string } = env,
  ): Response | Promise<Response> => callApi(request, settings)
  return { database, env, cache, externalFetch, api, ...signingKeys }
}

const keys = Promise.withResolvers<SigningKeys>()

// oxlint-disable-next-line vitest/require-top-level-describe -- All authentication suites must share exactly one pair of generated signing keys and one rotation key per file.
beforeAll(async () => {
  keys.resolve(await generateSigningKeys())
})

describe('shared browser authentication and provisioning', () => {
  test.each([false, true])(
    'verifies a real signed Access %s credential and provisions its current identity',
    async (cookie) => {
      const { database, env, externalFetch, token } = await createAuthFixture(await keys.promise)
      const principal = await runBrowserAuthentication(browser(await token(), cookie), env)

      expect(principal).toMatchObject({
        auth: { kind: 'human', method: 'access' },
        user: { email: 'person@example.test', name: 'person' },
      })
      expect(
        database.sqlite
          .prepare('SELECT role FROM workspace_members WHERE user_id = ? AND workspace_id = ?')
          .get(principal.user.id, 'workspace-a')?.role,
      ).toBe('member')
      expect(env).not.toHaveProperty('JWT_SECRET')
      expect(JSON.stringify(principal)).not.toContain('CF_Authorization')
      expect(externalFetch).not.toHaveBeenCalled()
    },
  )

  test('verifies signed claims directly through the shared verifier', async () => {
    const { token, key, otherPair } = await createAuthFixture(await keys.promise)

    await expect(runVerification(await token(), [key])).resolves.toStrictEqual({
      email: 'person@example.test',
    })
    await expect(runVerification(await token(undefined, otherPair), [key])).resolves.toBeUndefined()
    await expect(runVerification(await token({ aud: ['wrong-audience'] }), [key])).resolves.toBeUndefined()
  })

  test('verifies the original Access bytes and falls through unusable and nonmatching keys regardless of kid', async () => {
    const { otherKey } = await keys.promise
    const jwt = `${fixedHeader}.${fixedPayload}.${fixedSignature}`
    const unusableKeys = [
      { ...fixedPublicKey, alg: 'RS512' },
      { ...fixedPublicKey, use: 'enc' },
      { ...fixedPublicKey, key_ops: ['sign'] },
      { ...fixedPublicKey, key_ops: ['verify', 'verify'] },
      otherKey,
    ]

    await expect(runVerification(jwt, unusableKeys)).resolves.toBeUndefined()
    await expect(runVerification(jwt, [...unusableKeys, { ...fixedPublicKey, ext: false }])).resolves.toStrictEqual({
      email: 'person@example.test',
    })

    const compactHeader = Base64Url.encode(JSON.stringify({ kid: 'not-the-valid-key', alg: 'RS256' }))

    await expect(
      runVerification(`${compactHeader}.${fixedPayload}.${fixedSignature}`, [fixedPublicKey]),
    ).resolves.toBeUndefined()
  })
})

describe('authentication API transport', () => {
  test('preserves exact API Access success and invalid-token response contracts', async () => {
    const { api, token } = await createAuthFixture(await keys.promise)
    const allowed = await api(browser(await token(), true))

    expect(allowed.status).toBe(200)
    await expect(allowed.json()).resolves.toMatchObject({
      auth: { kind: 'human', method: 'access' },
      user: { email: 'person@example.test' },
    })

    const denied = await api(browser('invalid'))

    expect(denied.status).toBe(401)
    await expect(denied.json()).resolves.toStrictEqual({ error: 'Invalid Access token' })
    expect(denied.headers.get('set-cookie')).toBeNull()
  })

  test('preserves API 503 when Access JWKS is unavailable instead of a login verdict', async () => {
    const { cache, externalFetch, api, token } = await createAuthFixture(await keys.promise)
    await cache.delete('cf-access-certs')
    simulateJwksFailure(externalFetch, 'network')
    const denied = await api(browser(await token()))

    expect(denied.status).toBe(503)
    await expect(denied.json()).resolves.toStrictEqual({ error: 'Authentication temporarily unavailable' })
  })

  test('keeps the API dev bypass disabled for MCP while preserving its browser strategy', async () => {
    const { env, api } = await createAuthFixture(await keys.promise)
    env.ENVIRONMENT = 'development'
    env.DEV_USER_EMAIL = 'dev@example.test'
    const result = await api(new Request('https://api.example.test/auth/me'))

    expect(result.status).toBe(200)

    const denied = await api(new Request('https://api.example.test/mcp/workspace-a'))

    expect(denied.status).toBe(401)
    expect(denied.headers.get('www-authenticate')).toContain('Bearer')
  })

  test('preserves the API-only opt-in public viewer fallback and invalid-credential precedence', async () => {
    const { env, api } = await createAuthFixture(await keys.promise)
    const settings = { ...env, PUBLIC_READ_ONLY: 'true' }
    const allowed = await api(new Request('https://api.example.test/auth/me'), settings)

    expect(allowed.status).toBe(200)
    await expect(allowed.json()).resolves.toMatchObject({
      auth: { kind: 'human', method: 'public' },
      user: { email: 'public-viewer@projektor.local' },
    })

    const denied = await api(browser('invalid'), settings)

    expect(denied.status).toBe(401)
    await expect(denied.json()).resolves.toStrictEqual({ error: 'Invalid Access token' })
  })
})

describe('signed claim validation and signing key refresh', () => {
  test.each([
    { exp: 1 },
    { exp: undefined },
    { aud: ['wrong-audience'] },
    { aud: undefined },
    { iss: 'https://wrong.example.test' },
    { iss: undefined },
    { email: undefined },
    { email: '' },
  ])('rejects invalid or expired signed claims %j without DB or JWKS IO', async (claims) => {
    const { database, env, externalFetch, token } = await createAuthFixture(await keys.promise)
    const prepare = vi.spyOn(database.db, 'prepare')
    const jwt = await token(claims)

    await expect(runBrowserAuthentication(browser(jwt), env)).rejects.toMatchObject({
      message: 'Invalid Access token',
      status: 401,
    })
    expect(prepare).not.toHaveBeenCalled()
    expect(externalFetch).not.toHaveBeenCalled()
  })

  test('rejects an unsupported signing algorithm before JWKS IO', async () => {
    const { env, externalFetch, token, pair } = await createAuthFixture(await keys.promise)
    const jwt = await token(undefined, pair, 'HS256')

    await expect(runBrowserAuthentication(browser(jwt), env)).rejects.toMatchObject({
      status: 401,
    })
    expect(externalFetch).not.toHaveBeenCalled()
  })

  test('rejects malformed and incorrectly signed credentials without provisioning', async () => {
    const { database, env, token, otherPair } = await createAuthFixture(await keys.promise)
    const prepare = vi.spyOn(database.db, 'prepare')

    await expect(runBrowserAuthentication(browser('not-a-jwt'), env)).rejects.toMatchObject({ status: 401 })

    const jwt = await token(undefined, otherPair)

    await expect(runBrowserAuthentication(browser(jwt), env)).rejects.toMatchObject({
      message: 'Invalid Access token',
      status: 401,
    })
    expect(prepare).not.toHaveBeenCalled()
  })

  test('gives a header precedence over a cookie and never falls back to dev after invalid Access', async () => {
    const { database, env, token } = await createAuthFixture(await keys.promise)
    env.ENVIRONMENT = 'development'
    env.DEV_USER_EMAIL = 'dev@example.test'
    const cookieToken = await token()

    await expect(
      runBrowserAuthentication(
        new Request('https://front.example.test/', {
          headers: {
            'cf-access-jwt-assertion': 'invalid',
            cookie: `CF_Authorization=${cookieToken}`,
          },
        }),
        env,
      ),
    ).rejects.toMatchObject({ message: 'Invalid Access token', status: 401 })
    expect(database.sqlite.prepare('SELECT COUNT(*) AS count FROM users').get()?.count).toBe(0)
  })
})

describe('key refresh and browser fallback', () => {
  test('cancels a pending JWKS request without caching keys or provisioning a user', async () => {
    const { database, env, cache, externalFetch, token } = await createAuthFixture(await keys.promise)
    await cache.delete('cf-access-certs')
    const fetchStarted = Promise.withResolvers<AbortSignal>()
    externalFetch.mockImplementation(async (_request, init) => {
      const signal = init?.signal
      assert.ok(signal)
      const pending = Promise.withResolvers<Response>()
      signal.addEventListener(
        'abort',
        () => {
          pending.reject(signal.reason)
        },
        { once: true },
      )
      fetchStarted.resolve(signal)
      return pending.promise
    })
    const controller = new AbortController()
    const request = browser(await token())
    const auth = runTestEffect(authenticateBrowser(request, env), { signal: controller.signal })
    const cancel = async (): Promise<AbortSignal> => {
      const signal = await fetchStarted.promise
      controller.abort()
      return signal
    }
    const [signal] = await Promise.all([cancel(), expect(auth).rejects.toBeDefined()])

    expect(signal.aborted).toBe(true)
    await expect(cache.get('cf-access-certs')).resolves.toBeNull()
    expect(database.sqlite.prepare('SELECT COUNT(*) AS count FROM users').get()?.count).toBe(0)
  })

  test.each(['network', 'status', 'schema'])(
    'distinguishes JWKS %s unavailability from an invalid credential',
    async (failure) => {
      const { database, env, cache, externalFetch, token } = await createAuthFixture(await keys.promise)
      await cache.delete('cf-access-certs')
      const prepare = vi.spyOn(database.db, 'prepare')
      simulateJwksFailure(externalFetch, failure)
      const jwt = await token()

      await expect(runBrowserAuthentication(browser(jwt), env)).rejects.toMatchObject({
        message: 'Authentication temporarily unavailable',
        status: 503,
      })
      expect(prepare).not.toHaveBeenCalled()

      const input = externalFetch.mock.calls[0]?.[0]
      assert.isDefined(input)

      expect(new Request(input).url).toBe(`${issuer}/cdn-cgi/access/certs`)
    },
  )

  test('refreshes a rotated signing key once and verifies against the real replacement', async () => {
    const { env, cache, externalFetch, token, otherPair, otherKey } = await createAuthFixture(await keys.promise)
    vi.spyOn(Date, 'now').mockReturnValue(currentEpochMilliseconds() + 120_000)
    externalFetch.mockResolvedValue(Response.json({ keys: [otherKey] }))
    const jwt = await token(undefined, otherPair)

    await expect(runBrowserAuthentication(browser(jwt), env)).resolves.toMatchObject({
      auth: { kind: 'human', method: 'access' },
    })
    expect(externalFetch).toHaveBeenCalledOnce()

    const cached = await cache.get('cf-access-certs')
    assert.ok(Predicate.isString(cached))

    expect(JSON.parse(cached)).toMatchObject([otherKey])
  })

  test('uses the dev identity only in explicit development and never in production', async () => {
    const { database, env, externalFetch } = await createAuthFixture(await keys.promise)
    env.DEV_USER_EMAIL = 'dev@example.test'
    const request = new Request('https://front.example.test/')

    await expect(runBrowserAuthentication(request, env)).rejects.toStrictEqual(
      new BrowserAuthenticationError(401, 'Unauthorized'),
    )
    expect(database.sqlite.prepare('SELECT COUNT(*) AS count FROM users').get()?.count).toBe(0)

    env.ENVIRONMENT = 'development'

    await expect(runBrowserAuthentication(request, env)).resolves.toMatchObject({
      auth: { kind: 'human', method: 'dev' },
      user: { email: 'dev@example.test' },
    })
    expect(externalFetch).not.toHaveBeenCalled()
  })
})
