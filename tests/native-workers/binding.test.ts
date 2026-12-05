import { BrowserCrypto } from '@effect/platform-browser'
import { env as nativeApiEnv } from 'cloudflare:workers'
import { Effect, Iterable, Predicate, Schema } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { decodeCoreReply, makeCoreClient } from 'projektor/core-client'
import { describe, expect, test, assert } from 'vite-plus/test'

import type { FixtureCore } from '#api/test/env.d.ts'
import { env } from '#api/test/fixture-api.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'

const fixtureUuid = SecureRandom.SecureRandom.use((service) => service.uuidV4()).pipe(
  Effect.provide(BrowserCrypto.layerSecureRandom),
)

const core = nativeApiEnv.CORE

const check = async (binding: FixtureCore): Promise<unknown> =>
  runTestEffect(decodeCoreReply(Schema.Unknown, makeCoreClient(binding).apiCheckRateLimit({ ip: '203.0.113.254' })))

describe('actual native API and Core topology', () => {
  test('does not give the public API database, cache or file capabilities', () => {
    expect.hasAssertions()
    Iterable.forEach(['DB', 'KV', 'R2'], (name) => {
      expect(name in nativeApiEnv).toBe(false)
    })
  })

  test('keeps real native storage in the private Core isolate', async () => {
    assert.isDefined(core, 'The actual native Core fixture binding is missing')
    await expect(core.fixtureEnvironment()).resolves.toMatchObject({ cache: true, database: true, files: true })
  })

  test('dispatches the official named Core RPC protocol through root and configured session bindings', async () => {
    expect.hasAssertions()
    const session = await core.fixtureSession({ DEV_USER_EMAIL: '' })
    await runInOrder([core, session], async (binding): Promise<void> => {
      const wire = await runTestEffect(makeCoreClient(binding).apiCheckRateLimit({}))
      expect(wire).toSatisfy(Predicate.isString)
      expect(JSON.parse(wire)).toHaveProperty('_tag')
      const decoded = await runTestEffect(
        decodeCoreReply(Schema.Unknown, makeCoreClient(binding).apiCheckRateLimit({})),
      )
      expect(decoded).toHaveProperty('_tag', 'None')
    })
  })

  test('applies each session policy inside actual named Core handlers, not only fixture inspection', async () => {
    const epoch = `native-session-policy-${await runTestEffect(fixtureUuid)}`
    const [restricted, ordinary] = await Promise.all([
      core.fixtureSession({
        RATE_LIMIT_TEST_EPOCH: epoch,
        RATE_LIMIT_TEST_NOW_MS: '1700000000000',
        RATE_LIMIT_AUTH_MAX: '1',
      }),
      core.fixtureSession({
        RATE_LIMIT_TEST_EPOCH: epoch,
        RATE_LIMIT_TEST_NOW_MS: '1700000000000',
        RATE_LIMIT_AUTH_MAX: '10',
      }),
    ])
    await expect(check(restricted)).resolves.toHaveProperty('_tag', 'None')
    const limited = await check(restricted)
    expect(limited).toHaveProperty('_tag', 'Some')
    expect(limited).toHaveProperty('value.retryAfter', expect.any(Number))
    await expect(check(ordinary)).resolves.toHaveProperty('_tag', 'None')
  })

  test('creates independently configured native Core sessions without shared policy state', async () => {
    const [first, second] = await Promise.all([
      core.fixtureSession({ DEV_USER_EMAIL: 'first@example.test', BRAND_NAME: 'First' }),
      core.fixtureSession({ DEV_USER_EMAIL: 'second@example.test', BRAND_NAME: 'Second' }),
    ])
    const [firstPolicy, secondPolicy, rootPolicy] = await Promise.all([
      first.fixtureEnvironment(),
      second.fixtureEnvironment(),
      core.fixtureEnvironment(),
    ])
    expect(firstPolicy).toMatchObject({ brandName: 'First', devEmail: 'first@example.test' })
    expect(secondPolicy).toMatchObject({ brandName: 'Second', devEmail: 'second@example.test' })
    expect(rootPolicy).toMatchObject({ devEmail: '' })
    expect(rootPolicy).not.toHaveProperty('brandName')
  })
})

describe('native R2 fixture operations', () => {
  test('streams bytes and preserves metadata-only reads across real RPC', async () => {
    const key = `native-fixture/${await runTestEffect(fixtureUuid)}`
    const bytes = 'bytes\0é'
    try {
      const body = new TextEncoder().encode(bytes)
      const stored = await env.R2.put(key, body, { httpMetadata: { contentType: 'text/plain' } })

      const content = await env.R2.get(key)
      assert.isNotNull(content)
      await expect(content.text()).resolves.toBe(bytes)
      const metadata = await env.R2.head(key)
      expect(metadata).toMatchObject({ key, httpMetadata: { contentType: 'text/plain' } })
      expect(metadata).not.toHaveProperty('body')
      const unmodified = await env.R2.get(key, { onlyIf: { etagDoesNotMatch: stored.etag } })
      expect(unmodified).toMatchObject({ key, etag: stored.etag })
      expect(unmodified).not.toHaveProperty('body')
    } finally {
      await env.R2.delete(key)
    }
  })

  test('lists cursor pages while missing objects remain native nulls', async () => {
    const prefix = `native-fixture/${await runTestEffect(fixtureUuid)}/`
    const firstKey = `${prefix}a`
    const secondKey = `${prefix}b`
    try {
      await env.R2.put(firstKey, 'first')
      await env.R2.put(secondKey, 'second')

      const page = await env.R2.list({ prefix, limit: 1 })
      assert.isTrue(page.truncated)
      expect(page.objects).toMatchObject([{ key: firstKey }])
      const next = await env.R2.list({ prefix, cursor: page.cursor })
      expect(next.objects).toMatchObject([{ key: secondKey }])
      await expect(env.R2.get(`${prefix}missing`)).resolves.toBeNull()
    } finally {
      await env.R2.delete([firstKey, secondKey])
    }
  })
})
