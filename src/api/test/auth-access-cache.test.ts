import { describe, expect, test } from '@effect/vitest'
import { String, Schema } from 'effect'
import { decodeCoreReply, makeCoreClient } from 'projektor/core-client'

import { ApiPrincipal } from '#contracts/api-auth.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { REJECTED_SCRIPT_URL } from '#tests/rejected-script-url.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

import { encodeJwtPart, generateAccessSigningKeys, signTestJwt } from './access-signing-fixture.ts'
import {
  configureCore,
  createCoreFixtureSession,
  env,
  getCoreObservations,
  resetCoreAuthCaches,
  resetCoreObservations,
} from './fixture-api.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { ErrorMessageResponse, readNativeJson } from './response-json.ts'

const fetchAccessIdentity = async function fetchAccessIdentity(jwt: string): Promise<Response> {
  return fetchNativeApi('http://localhost/auth/me', { headers: { 'Cf-Access-Jwt-Assertion': jwt } })
}
const readAccessUser = async function readAccessUser(
  response: Response,
): Promise<{ user: { id: string; email: string } }> {
  return readNativeJson(response, Schema.Struct({ user: Schema.Struct({ email: Schema.String, id: Schema.String }) }))
}

const resetAccessIssuer = async function resetAccessIssuer(domain: string, audience: string): Promise<void> {
  env.CF_ACCESS_TEAM_DOMAIN = domain
  env.CF_ACCESS_AUDIENCE = audience
  await resetCoreAuthCaches()
  await resetCoreObservations()
}

/*
 * ---------------------------------------------------------------------------
 * PROJ-79 §2b: CF Access JWT — HTTP-level rejection paths
 * These tests go through fetchNativeApi to verify the middleware rejects early
 * without requiring the JWKS fetch path (network or KV).
 * ---------------------------------------------------------------------------
 */

describe('covers PROJ-79: CF Access JWT HTTP rejection paths', () => {
  test('malformed Cf-Access-Jwt-Assertion header returns 401', async () => {
    const res = await fetchNativeApi('http://localhost/api/issues', {
      headers: {
        'Cf-Access-Jwt-Assertion': 'not-a-valid-jwt',
        'X-Workspace-Slug': 'any-slug',
      },
    })

    expect(res.status).toBe(401)
  })

  test('covers JWT with only two segments returns 401', async () => {
    const res = await fetchNativeApi('http://localhost/api/issues', {
      headers: {
        'Cf-Access-Jwt-Assertion': 'eyJhbGciOiJSUzI1NiJ9.eyJlbWFpbCI6InRlc3QifQ',
        'X-Workspace-Slug': 'any-slug',
      },
    })

    expect(res.status).toBe(401)
  })

  test('covers JWT with non-RS256 alg header returns 401', async () => {
    // Header: {"alg":"HS256"}, payload: {"exp": far-future, "email":"x"}, bogus sig
    const header = btoa(JSON.stringify({ alg: 'HS256' }))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '')
    const payload = btoa(JSON.stringify({ exp: currentEpochSeconds() + 3600, email: 'x@x.com' }))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '')
    const jwt = `${header}.${payload}.fakesig`

    const res = await fetchNativeApi('http://localhost/api/issues', {
      headers: {
        'Cf-Access-Jwt-Assertion': jwt,
        'X-Workspace-Slug': 'any-slug',
      },
    })

    expect(res.status).toBe(401)
  })

  test('expired CF Access JWT (exp < now) returns 401 before any key fetch', async () => {
    const header = encodeJwtPart([
      ['alg', 'RS256'],
      ['typ', 'JWT'],
    ])
    const payload = encodeJwtPart([
      // Already expired
      ['exp', currentEpochSeconds() - 60],
      ['email', 'old@example.com'],
    ])
    const jwt = `${header}.${payload}.fakesig`

    const res = await fetchNativeApi('http://localhost/api/issues', {
      headers: {
        'Cf-Access-Jwt-Assertion': jwt,
        'X-Workspace-Slug': 'any-slug',
      },
    })

    expect(res.status).toBe(401)
  })

  test('covers PROJ-879: a JWT without email returns 401, not 500', async () => {
    const aud = 'http-879-aud'
    const domain = 'http-879.cloudflareaccess.com'
    const prev = { a: env.CF_ACCESS_AUDIENCE, d: env.CF_ACCESS_TEAM_DOMAIN }
    env.CF_ACCESS_AUDIENCE = aud
    env.CF_ACCESS_TEAM_DOMAIN = domain
    try {
      const header = encodeJwtPart([
        ['alg', 'RS256'],
        ['typ', 'JWT'],
      ])
      const payload = encodeJwtPart([
        ['exp', currentEpochSeconds() + 3600],
        ['aud', aud],
        ['iss', `https://${domain}`],
      ])
      const res = await fetchNativeApi('http://localhost/api/issues', {
        headers: {
          'Cf-Access-Jwt-Assertion': `${header}.${payload}.fakesig`,
          'X-Workspace-Slug': 'x',
        },
      })

      expect(res.status).toBe(401)
    } finally {
      env.CF_ACCESS_AUDIENCE = prev.a
      env.CF_ACCESS_TEAM_DOMAIN = prev.d
    }
  })
})

/*
 * ---------------------------------------------------------------------------
 * PROJ-354: isolate-local auth caches survive KV backing-store loss
 * (getCfAccessKeys / upsertUserByEmail are memoized per-isolate so most
 * requests never touch KV at all — this proves the local cache, not just KV,
 * is what's serving the second request).
 * ---------------------------------------------------------------------------
 */

describe('covers PROJ-354: CF Access auth caches are isolate-local', () => {
  test('second CF Access login succeeds after both KV cache entries are deleted', async () => {
    const { privateKey, publicJwk } = await generateAccessSigningKeys()

    const domain = 'test-cf-access.example.com'
    const audience = 'proj-354-audience'
    const email = `proj-354-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`

    await resetAccessIssuer(domain, audience)
    await configureCore({ FIXTURE_JWKS_MODE: 'reject' })
    // Pre-seed Core's KV. Any network fetch in this case is a fixture failure.
    await env.KV.put('cf-access-certs', JSON.stringify([publicJwk]))

    const jwt = await signTestJwt(privateKey, [
      ['exp', currentEpochSeconds() + 3600],
      ['aud', audience],
      ['iss', `https://${domain}`],
      ['email', email],
    ])

    const first = await fetchAccessIdentity(jwt)

    expect(first.status).toBe(200)

    const { user: firstUser } = await readAccessUser(first)

    expect(firstUser.email).toBe(email)

    /*
     * Delete both KV entries the first request would have populated. If the
     * second request only relied on KV, it would now have to re-fetch the
     * JWKS over the network (which fails in this test env) and re-run the
     * D1 upsert path from scratch — it should instead be served entirely
     * from the isolate-local caches.
     */
    await env.KV.delete('cf-access-certs')
    await env.KV.delete(`user-by-email:${email}`)

    const second = await fetchAccessIdentity(jwt)

    expect(second.status).toBe(200)
    await expect(readAccessUser(second)).resolves.toMatchObject({ user: { email, id: firstUser.id } })
    await expect(getCoreObservations()).resolves.toHaveProperty('jwksFetches.length', 0)

    await configureCore()
  })
})

// Concurrent native requests retain their own test-only network policy.

describe('native Core authentication invocation isolation', () => {
  test('concurrent signed Access sessions fetch only their own configured JWKS endpoint', async () => {
    expect.hasAssertions()

    const sessions = await Promise.all(
      ['first', 'second'].map(async (name) => {
        const pair = await generateAccessSigningKeys()
        const epoch = await runTestEffect(fixtureUuid)
        const domain = `${name}-${epoch}.example.com`
        const email = `${name}-${epoch}@example.com`
        const audience = `${name}-${epoch}`
        const { publicJwk } = pair
        const jwt = await signTestJwt(pair.privateKey, [
          ['exp', currentEpochSeconds() + 3600],
          ['aud', audience],
          ['iss', `https://${domain}`],
          ['email', email],
        ])
        const binding = await createCoreFixtureSession({
          RATE_LIMIT_TEST_EPOCH: epoch,
          CF_ACCESS_TEAM_DOMAIN: domain,
          CF_ACCESS_AUDIENCE: audience,
          FIXTURE_JWKS_BODY: JSON.stringify({ keys: [publicJwk] }),
          FIXTURE_AUTH_KV_GET_FAILURE: 'cf-access-certs',
        })
        return { binding, epoch, domain, email, jwt }
      }),
    )

    await resetCoreAuthCaches()
    const principals = await Promise.all(
      sessions.map(async ({ binding, jwt }) =>
        runTestEffect(
          decodeCoreReply(
            ApiPrincipal,
            makeCoreClient(binding).apiAuthenticate({
              requestUrl: 'http://localhost/auth/me',
              method: 'GET',
              accessJwt: jwt,
            }),
          ),
        ),
      ),
    )

    expect(principals.map((principal) => principal.user.email)).toStrictEqual(sessions.map(({ email }) => email))

    await runInOrder(sessions, async ({ epoch, domain }): Promise<void> => {
      const observation = await getCoreObservations(epoch)

      expect(observation.authenticateCalls).toBe(1)
      expect(observation.jwksFetches).toStrictEqual([`https://${domain}/cdn-cgi/access/certs`])
      expect(observation.authCacheGets).toContain('cf-access-certs')
    })
    await resetCoreAuthCaches()
  })
})

// A stale signing key forces one refresh, with a cooldown for invalid signatures.
describe('covers PROJ-358: JWKS force-refresh on signature verification failure', () => {
  test("uncached-key token authenticates via forced refresh; bad sig within cooldown doesn't refetch again", async () => {
    /*
     * `otherKeyPair` is never returned by the Core network fixture, so a token signed
     * with it never matches whatever the cache holds — used for the
     * cooldown assertion without needing a second real refresh.
     */
    const currentKeyPair = await generateAccessSigningKeys()
    const otherKeyPair = await generateAccessSigningKeys()

    const domain = `proj-358-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}.example.com`
    const audience = 'proj-358-audience'
    const email = `proj-358-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
    const now = currentEpochSeconds()

    await resetAccessIssuer(domain, audience)
    /*
     * A real but stale signing key makes the initial verification fail, so
     * success requires the production force-refresh path rather than a cold fetch.
     */
    await env.KV.put('cf-access-certs', JSON.stringify([otherKeyPair.publicJwk]))
    await configureCore({ FIXTURE_JWKS_BODY: JSON.stringify({ keys: [currentKeyPair.publicJwk] }) })

    try {
      /*
       * The pre-seeded stale key cannot verify this token. Core must fetch the
       * current keys and retry the real signature verification.
       */
      const currentJwt = await signTestJwt(currentKeyPair.privateKey, [
        ['exp', now + 3600],
        ['aud', audience],
        ['iss', `https://${domain}`],
        ['email', email],
      ])
      const rotated = await fetchAccessIdentity(currentJwt)

      expect(rotated.status).toBe(200)
      await expect(getCoreObservations()).resolves.toHaveProperty('jwksFetches.length', 1)

      /*
       * The cache now holds only currentPublicJwk, so a token signed by an
       * unrelated key still doesn't verify — but the forced refresh above
       * happened moments ago, so the cooldown should block a second fetch.
       */
      const badJwt = await signTestJwt(otherKeyPair.privateKey, [
        ['exp', now + 3600],
        ['aud', audience],
        ['iss', `https://${domain}`],
        ['email', email],
      ])
      const stillBad = await fetchAccessIdentity(badJwt)

      expect(stillBad.status).toBe(401)
      await expect(getCoreObservations()).resolves.toHaveProperty('jwksFetches.length', 1)
    } finally {
      await configureCore()
    }
  })
})

describe("covers PROJ-730: JWKS cache write failure doesn't fail auth", () => {
  test('a successful JWKS fetch still authenticates when caching it in KV fails', async () => {
    const { privateKey, publicJwk } = await generateAccessSigningKeys()

    const domain = `proj-730-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}.example.com`
    const audience = 'proj-730-audience'
    env.CF_ACCESS_TEAM_DOMAIN = domain
    env.CF_ACCESS_AUDIENCE = audience

    await resetCoreAuthCaches()
    await env.KV.delete('cf-access-certs')

    await resetCoreObservations()
    await configureCore({
      FIXTURE_JWKS_BODY: JSON.stringify({ keys: [publicJwk] }),
      FIXTURE_AUTH_KV_PUT_FAILURE: 'cf-access-certs',
    })

    try {
      const jwt = await signTestJwt(privateKey, [
        ['exp', currentEpochSeconds() + 3600],
        ['aud', audience],
        ['iss', `https://${domain}`],
        ['email', `proj-730-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`],
      ])

      const res = await fetchAccessIdentity(jwt)

      expect(res.status).toBe(200)

      const authObservations = await getCoreObservations()

      expect(authObservations.authCachePuts).toContain('cf-access-certs')
      await expect(env.KV.get('cf-access-certs')).resolves.toBeNull()
    } finally {
      await configureCore()
    }
  })
})

describe('covers PROJ-735: JWKS cache read failure falls back to a fresh fetch', () => {
  test("a KV read error doesn't fail auth — falls through to fetching fresh certs", async () => {
    const { privateKey, publicJwk } = await generateAccessSigningKeys()

    const domain = `proj-735-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}.example.com`
    const audience = 'proj-735-audience'
    env.CF_ACCESS_TEAM_DOMAIN = domain
    env.CF_ACCESS_AUDIENCE = audience

    await resetCoreAuthCaches()

    await resetCoreObservations()
    await configureCore({
      FIXTURE_JWKS_BODY: JSON.stringify({ keys: [publicJwk] }),
      FIXTURE_AUTH_KV_GET_FAILURE: 'cf-access-certs',
    })

    try {
      const jwt = await signTestJwt(privateKey, [
        ['exp', currentEpochSeconds() + 3600],
        ['aud', audience],
        ['iss', `https://${domain}`],
        ['email', `proj-735-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`],
      ])

      const res = await fetchAccessIdentity(jwt)

      expect(res.status).toBe(200)

      const observation = await getCoreObservations()

      expect(observation.authCacheGets).toContain('cf-access-certs')
      expect(observation.jwksFetches).toHaveLength(1)
    } finally {
      await configureCore()
    }
  })
})

describe('covers PROJ-746: user-by-email cache read failure falls back to the DB upsert', () => {
  test("a KV read error on the user cache doesn't fail auth — falls through to the DB", async () => {
    const { privateKey, publicJwk } = await generateAccessSigningKeys()

    const domain = `proj-746-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}.example.com`
    const audience = 'proj-746-audience'
    env.CF_ACCESS_TEAM_DOMAIN = domain
    env.CF_ACCESS_AUDIENCE = audience

    await resetCoreAuthCaches()
    await env.KV.delete('cf-access-certs')
    await resetCoreObservations()
    await configureCore({
      FIXTURE_JWKS_BODY: JSON.stringify({ keys: [publicJwk] }),
      FIXTURE_AUTH_KV_GET_FAILURE: 'user-by-email',
    })

    try {
      const email = `proj-746-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const jwt = await signTestJwt(privateKey, [
        ['exp', currentEpochSeconds() + 3600],
        ['aud', audience],
        ['iss', `https://${domain}`],
        ['email', email],
      ])

      const res = await fetchAccessIdentity(jwt)

      expect(res.status).toBe(200)

      const row = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first()

      expect(row).not.toBeNull()

      const authObservations = await getCoreObservations()

      expect(authObservations.authCacheGets).toContain(`user-by-email:${email}`)
    } finally {
      await configureCore()
    }
  })
})

/*
 * ---------------------------------------------------------------------------
 * PROJ-430: an auth *infrastructure* failure (the JWKS endpoint unreachable)
 * must not masquerade as a session problem. The frontend reloads the page to
 * re-authenticate on a 401 (PROJ-427), so answering a certs-fetch failure with
 * a 401 sends the client off to re-login for something re-login cannot fix.
 * It must also not be a bare, unlogged 500.
 * ---------------------------------------------------------------------------
 */

describe('covers PROJ-430: CF Access certs fetch failure', () => {
  test('returns 503, not 401 or 500, when the JWKS endpoint is unreachable', async () => {
    const { privateKey } = await generateAccessSigningKeys()

    const domain = 'proj-430-unreachable.example.com'
    const audience = 'proj-430-audience'
    env.CF_ACCESS_TEAM_DOMAIN = domain
    env.CF_ACCESS_AUDIENCE = audience

    // Cold both cache layers so validateCfAccessJwt has to hit the network.
    await resetCoreAuthCaches()
    await env.KV.delete('cf-access-certs')

    // Simulate the outage in Core's isolate, where certificate retrieval runs.
    await resetCoreObservations()
    await configureCore({ FIXTURE_JWKS_MODE: 'reject' })

    try {
      // Claims are entirely valid — only the certs fetch is broken.
      const jwt = await signTestJwt(privateKey, [
        ['exp', currentEpochSeconds() + 3600],
        ['aud', audience],
        ['iss', `https://${domain}`],
        ['email', `proj-430-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`],
      ])

      const res = await fetchAccessIdentity(jwt)

      expect(res.status).toBe(503)

      const jwksObservations = await getCoreObservations()

      expect(jwksObservations.jwksFetches).toStrictEqual([`https://${domain}/cdn-cgi/access/certs`])

      const body = await readNativeJson(res, ErrorMessageResponse)

      expect(body).toStrictEqual({
        error: 'Authentication temporarily unavailable',
      })
    } finally {
      await configureCore()
    }
  })

  describe('handles GET /auth/login', () => {
    test('redirects to default root / with 302 when redirect_url query is omitted', async () => {
      const res = await fetchNativeApi('http://localhost/auth/login', {
        redirect: 'manual',
      })

      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe('/')
    })

    test('redirects to specified redirect_url with 302', async () => {
      const res = await fetchNativeApi('http://localhost/auth/login?redirect_url=/projects/view/proj-1', {
        redirect: 'manual',
      })

      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe('/projects/view/proj-1')
    })

    test('falls back to / for an absolute-URL redirect_url', async () => {
      const res = await fetchNativeApi('http://localhost/auth/login?redirect_url=https://evil.example.com', {
        redirect: 'manual',
      })

      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe('/')
    })

    test('falls back to / for a protocol-relative redirect_url', async () => {
      const res = await fetchNativeApi('http://localhost/auth/login?redirect_url=//evil.example.com', {
        redirect: 'manual',
      })

      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe('/')
    })

    test('falls back to / for a javascript: redirect_url', async () => {
      const res = await fetchNativeApi(
        `http://localhost/auth/login?redirect_url=${encodeURIComponent(REJECTED_SCRIPT_URL)}`,
        { redirect: 'manual' },
      )

      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe('/')
    })
  })
})
