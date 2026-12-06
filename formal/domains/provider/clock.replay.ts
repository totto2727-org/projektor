import { Effect } from 'effect'
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test'

import { generateAccessSigningKeys, signTestJwt } from '#api/test/access-signing-fixture.ts'
import type { AccessSigningKeys } from '#api/test/access-signing-fixture.ts'
import { resetProvisioningCacheForTests } from '#commands/provisioning.ts'
import { HTTP_SERVICE_UNAVAILABLE, HTTP_UNAUTHORIZED } from '#contracts/http-status.ts'
import {
  currentEpochMilliseconds,
  currentEpochSeconds,
  MILLISECONDS_PER_SECOND,
  SECONDS_PER_HOUR,
  SECONDS_PER_MINUTE,
} from '#contracts/time.ts'
import { authenticateBrowser, BrowserAuthenticationError, resetAuthCachesForTests } from '#services/authentication.ts'
import type { BrowserAuthEnvironment } from '#services/authentication.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { inMemoryKV } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

const domain = 'formal-clock.invalid'
const email = 'provider-clock@example.invalid'
const audience = 'formal-clock'
const hour = SECONDS_PER_HOUR * MILLISECONDS_PER_SECOND
const minute = SECONDS_PER_MINUTE * MILLISECONDS_PER_SECOND
const tick = 1
const certs = 'cf-access-certs'
const call = async (key: AccessSigningKeys, env: BrowserAuthEnvironment): Promise<string | number> => {
  const token = await signTestJwt(key.privateKey, [
    ['iss', `https://${domain}`],
    ['aud', audience],
    ['email', email],
    ['exp', currentEpochSeconds() + SECONDS_PER_HOUR],
  ])
  return runTestEffect(
    authenticateBrowser(
      new Request('https://app.invalid/', { headers: { 'cf-access-jwt-assertion': token } }),
      env,
    ).pipe(
      Effect.map((principal) => principal.user.id),
      Effect.catchIf(
        (cause) => cause instanceof BrowserAuthenticationError,
        (failure) => Effect.succeed(failure.status),
      ),
    ),
  )
}
const fixture = (): BrowserAuthEnvironment => {
  resetAuthCachesForTests()
  resetProvisioningCacheForTests()
  const database = createTestDatabase()
  onTestFinished(() => {
    vi.restoreAllMocks()
    database.close()
  })
  database.sqlite.exec("INSERT INTO workspaces(id,name,slug,created_at) VALUES ('clock','Clock','clock',1)")
  return {
    DB: database.db,
    KV: inMemoryKV(),
    ENVIRONMENT: 'production',
    CF_ACCESS_TEAM_DOMAIN: domain,
    CF_ACCESS_AUDIENCE: audience,
    DEFAULT_WORKSPACE_SLUG: 'clock',
    AUTO_JOIN_ROLE: 'member',
  }
}
const keys = (key: AccessSigningKeys): Response => Response.json({ keys: [key.publicJwk] })
const failed = (): Response => new Response('Fixture unavailable', { status: HTTP_SERVICE_UNAVAILABLE })
interface Timeline {
  at: (offset: number, signingKey: AccessSigningKeys) => Promise<[string | number, number]>
  publish: (key?: AccessSigningKeys) => void
}
const timeline = (env: BrowserAuthEnvironment): Timeline => {
  const base = currentEpochMilliseconds() + hour
  const now = vi.spyOn(Date, 'now').mockReturnValue(base)
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(failed())
  return {
    publish: (key) => {
      fetcher.mockResolvedValue(key ? keys(key) : failed())
    },
    at: async (offset, signingKey) => {
      now.mockReturnValue(base + offset)
      fetcher.mockClear()
      const outcome = await call(signingKey, env)
      return [outcome, fetcher.mock.calls.length]
    },
  }
}
const start = 0
const noFetch = 0
const oneFetch = 1

describe('provider clock boundaries', () => {
  test('holds the local key through the last millisecond before its TTL', async () => {
    const env = fixture()
    const clock = timeline(env)
    const first = await generateAccessSigningKeys()
    const put = vi.spyOn(env.KV, 'put')
    clock.publish(first)
    const [id, count] = await clock.at(start, first)
    expect(id).toBeTypeOf('string')
    expect(count).toBe(oneFetch)
    expect(put).toHaveBeenCalledWith(certs, expect.any(String), { expirationTtl: SECONDS_PER_HOUR })
    await env.KV.delete(certs)
    clock.publish()
    await expect(clock.at(hour - tick, first)).resolves.toStrictEqual([id, noFetch])
    await expect(clock.at(hour, first)).resolves.toStrictEqual([HTTP_SERVICE_UNAVAILABLE, oneFetch])
  })

  test('queries a recovered provider at the refresh deadline but not one millisecond before', async () => {
    const env = fixture()
    const clock = timeline(env)
    const [first, second] = await Promise.all([generateAccessSigningKeys(), generateAccessSigningKeys()])
    clock.publish(first)
    const [id] = await clock.at(start, first)
    expect(id).toBeTypeOf('string')
    clock.publish()
    await expect(clock.at(tick, second)).resolves.toStrictEqual([HTTP_SERVICE_UNAVAILABLE, oneFetch])
    clock.publish(second)
    await expect(clock.at(tick + minute - tick, second)).resolves.toStrictEqual([HTTP_UNAUTHORIZED, noFetch])
    await expect(clock.at(tick + minute, second)).resolves.toStrictEqual([id, oneFetch])
  })
})
