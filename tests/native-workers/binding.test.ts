import { BrowserCrypto } from '@effect/platform-browser'
import { env as nativeApiEnv } from 'cloudflare:workers'
import { Effect, Iterable, Predicate, Schema } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { decodeCoreReply, makeCoreClient } from 'projektor/core-client'
import { describe, expect, test, assert } from 'vite-plus/test'

import { runTestEffect, runInOrder } from '#tests/run-effect.ts'

import type NativeFixtureCore from './core.worker'

const fixtureUuid = SecureRandom.SecureRandom.use((service) => service.uuidV4()).pipe(
  Effect.provide(BrowserCrypto.layerSecureRandom),
)

interface FixtureBinding {
  fixtureEnvironment: () => Promise<ReturnType<NativeFixtureCore['fixtureEnvironment']>>
  fixtureSession: (...args: Parameters<NativeFixtureCore['fixtureSession']>) => Promise<FixtureBinding>
}

// oxlint-disable-next-line rules/no-type-predicate -- Workerd RPC proxies expose callable stubs through property access rather than own schema fields.
const isFixtureBinding = (value: unknown): value is FixtureBinding =>
  Predicate.isObjectKeyword(value) &&
  !Predicate.isFunction(value) &&
  Predicate.isFunction(Reflect.get(value, 'fixtureEnvironment')) &&
  Predicate.isFunction(Reflect.get(value, 'fixtureSession'))

const fixtureBinding = function fixtureBinding(value: unknown): FixtureBinding {
  assert.ok(isFixtureBinding(value), 'The actual native Core fixture binding is missing')
  return value
}

const core = fixtureBinding(Reflect.get(nativeApiEnv, 'CORE'))

// This native client intentionally uses the established nullable wire shape, independent of the current domain codec.
const RateLimitWire = Schema.NullOr(Schema.Struct({ retryAfter: Schema.Number }))

const check = async (binding: FixtureBinding): Promise<typeof RateLimitWire.Type> =>
  runTestEffect(decodeCoreReply(RateLimitWire, makeCoreClient(binding).apiCheckRateLimit({ ip: '203.0.113.254' })))

describe('actual native API and Core topology', () => {
  test('does not give the public API database, cache or file capabilities', () => {
    expect.hasAssertions()
    Iterable.forEach(['DB', 'KV', 'R2'], (name) => {
      expect(name in nativeApiEnv).toBe(false)
    })
  })

  test('keeps real native storage in the private Core isolate', async () => {
    await expect(core.fixtureEnvironment()).resolves.toMatchObject({ cache: true, database: true, files: true })
  })

  test('dispatches the official named Core RPC protocol through root and configured session bindings', async () => {
    expect.hasAssertions()
    const session = await core.fixtureSession({ DEV_USER_EMAIL: '' })
    await runInOrder([core, session], async (binding): Promise<void> => {
      const wire = await runTestEffect(makeCoreClient(binding).apiCheckRateLimit({}))
      expect(wire).toSatisfy(Predicate.isString)
      expect(JSON.parse(wire)).toHaveProperty('_tag')
      const decoded = await runTestEffect(decodeCoreReply(RateLimitWire, makeCoreClient(binding).apiCheckRateLimit({})))
      expect(decoded).toBeNull()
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
    await expect(check(restricted)).resolves.toBeNull()
    await expect(check(restricted)).resolves.toHaveProperty('retryAfter', expect.any(Number))
    await expect(check(ordinary)).resolves.toBeNull()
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
    // oxlint-disable-next-line unicorn/no-null -- The root RPC reports a missing brand as an explicit nullable field.
    expect(rootPolicy).toMatchObject({ brandName: null, devEmail: '' })
  })
})
