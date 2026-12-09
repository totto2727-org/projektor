import { afterEach, describe, expect, test, vi } from '@effect/vitest'
import { Iterable, Predicate, Effect, Option, Schema, Function } from 'effect'
import type { Digest } from 'effect/crypto'
import { HttpEffect, HttpServerResponse } from 'effect/http'

import { ApiRequest } from '#api/http/request.ts'
import {
  bumpRateCounterEffect as apiBumpRateCounter,
  LIMITER_TIMEOUT_MS as apiTimeout,
  rateLimiterObjectName as apiObjectName,
  rateLimitMiddleware,
} from '#api/middleware/rate-limit.ts'
import { RateLimitResult } from '#contracts/request-rate-limit.ts'
import { makeApiRateLimitHandlers } from '#core/api/rate-limit.ts'
import type { CorePublicError } from '#core/client.ts'
import { decodeCoreReply } from '#core/client.ts'
import {
  bumpRateCounter,
  checkRateLimit,
  LIMITER_TIMEOUT_MS,
  rateLimiterObjectName,
} from '#services/request-rate-limit.ts'
import type { RequestRateLimitEnv } from '#services/request-rate-limit.ts'
import { runIndexedInOrder, runTestEffect } from '#tests/run-effect.ts'
import type { ApiEnv } from '#types'
import { inMemoryKV } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

const databases: ReturnType<typeof createTestDatabase>[] = []

type IncrementCounter = (key: string, windowSecs: number, nowSecs: number) => Promise<{ count: number; slot: number }>
interface RateLimitFixture {
  env: RequestRateLimitEnv
  apiEnv: ApiEnv
  handlers: ReturnType<typeof makeApiRateLimitHandlers<never>>
  increment: ReturnType<typeof vi.fn<IncrementCounter>>
  idFromName: ReturnType<typeof vi.fn<(key: string) => string>>
}
const fixture = function fixture(): ReturnType<typeof createTestDatabase> & RateLimitFixture {
  const database = createTestDatabase()
  databases.push(database)
  const counters = new Map<string, { count: number; slot: number }>()
  const increment = vi.fn<IncrementCounter>(async (key: string, windowSecs: number, nowSecs: number) => {
    const slot = Math.floor(nowSecs / windowSecs) * windowSecs
    const previous = counters.get(key)
    const counter = { count: previous?.slot === slot ? previous.count + 1 : 1, slot }
    counters.set(key, counter)
    return runTestEffect(Effect.succeed(counter))
  })
  // Bounded native namespace double, exposing only the RPC used by the kernel.
  const idFromName = vi.fn<(key: string) => string>((key: string) => key)
  const namespace = {
    idFromName,
    get: (key: string) => ({ increment: increment.bind(undefined, key) }),
  }
  const limiter = namespace as unknown as NonNullable<RequestRateLimitEnv['RATE_LIMITER']>
  const env: RequestRateLimitEnv = {
    DB: database.db,
    ENVIRONMENT: 'development',
    RATE_LIMITER: limiter,
    RATE_LIMIT_TEST_NOW_MS: '125000',
  }
  // An SDK-compatible binding substitute executes the real Core handlers against this SQLite fixture.
  const handlers = makeApiRateLimitHandlers(Effect.sync(() => env))
  const binding = {
    fetch: vi.fn<Fetcher['fetch']>().mockResolvedValue(new Response(undefined, { status: 404 })),
    connect: vi.fn<Fetcher['connect']>(),
    apiCheckRateLimit: Function.flow(handlers.apiCheckRateLimit, runTestEffect),
    apiBumpRateCounter: Function.flow(handlers.apiBumpRateCounter, runTestEffect),
  }
  const apiEnv: ApiEnv = {
    ...env,
    CORE: binding,
    OAUTH_KV: inMemoryKV(),
    JWT_SECRET: 'unused-by-rate-limit',
    CF_ACCESS_TEAM_DOMAIN: '',
    CF_ACCESS_AUDIENCE: '',
  }
  return { ...database, env, apiEnv, handlers, increment, idFromName }
}
const request = (headers?: HeadersInit): Request<unknown, CfProperties> =>
  new Request('https://example.test/api/issues', { headers })

const callApi = async (incoming: Request, env: ApiEnv): Promise<Response> => {
  const handler = Effect.succeed(HttpServerResponse.jsonUnsafe({ ok: true })).pipe(
    rateLimitMiddleware,
    // oxlint-disable-next-line rules/no-effect-provide -- Feed this rate-limit invocation its distinct request and limiter binding.
    Effect.provideService(ApiRequest, { request: incoming, env, executionCtx: { props: undefined } }),
  )
  const handle = HttpEffect.toWebHandler(handler)
  return handle(incoming)
}

const runCheckRateLimit = async (req: Request, env: RequestRateLimitEnv): Promise<{ retryAfter: number } | undefined> =>
  runTestEffect(checkRateLimit(req, env))

const runBumpRateCounter = async (env: RequestRateLimitEnv, key: string, windowSecs: number): Promise<number> =>
  runTestEffect(bumpRateCounter(env, key, windowSecs))

const consume = async function consume(count: number, req: Request, env: RequestRateLimitEnv): Promise<void> {
  await runIndexedInOrder(count, async (): Promise<void> => {
    await expect(runCheckRateLimit(req, env)).resolves.toBeUndefined()
  })
}

const resetRateLimitFixture = (): void => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  Iterable.forEach(databases.splice(0), (database) => {
    database.close()
  })
}

const expectIpBudgets = async function expectIpBudgets(env: RequestRateLimitEnv): Promise<void> {
  await expect(
    runCheckRateLimit(request({ Authorization: 'bearer token', 'CF-Connecting-IP': '1.2.3.4' }), env),
  ).resolves.toBeUndefined()
  await expect(runCheckRateLimit(request({ 'CF-Connecting-IP': '1.2.3.4' }), env)).resolves.toStrictEqual({
    retryAfter: 55,
  })
  await expect(runCheckRateLimit(request({ 'CF-Connecting-IP': '2.3.4.5' }), env)).resolves.toBeUndefined()
}
const expectSharedAdapterCounter = async function expectSharedAdapterCounter(
  testFixture: RateLimitFixture,
): Promise<void> {
  await expect(
    runTestEffect(apiBumpRateCounter({ ...testFixture.apiEnv, ENVIRONMENT: 'production' }, 'authfail:ip:test', 60)),
  ).resolves.toBe(1)
  expect({ timeout: apiTimeout, objectName: apiObjectName }).toStrictEqual({
    timeout: LIMITER_TIMEOUT_MS,
    objectName: rateLimiterObjectName,
  })
  await expect(runBumpRateCounter(testFixture.env, 'authfail:ip:test', 60)).resolves.toBe(2)
  expect(testFixture.increment).toHaveBeenCalledWith('authfail:ip:test', 60, 185)
}
const expectBatchFailureOpen = async function expectBatchFailureOpen(
  testFixture: ReturnType<typeof fixture>,
): Promise<void> {
  // oxlint-disable-next-line rules/require-tagged-error -- The fallback exercises a D1 driver rejection during its atomic batch.
  vi.spyOn(testFixture.db, 'batch').mockRejectedValueOnce(new Error('D1 unavailable'))
  vi.spyOn(console, 'error').mockImplementation(Function.constVoid)

  await expect(runCheckRateLimit(request(), testFixture.env)).resolves.toBeUndefined()
}

describe('shared request rate-limit policy', () => {
  afterEach(resetRateLimitFixture)

  test('retains 300 IP and 600 bearer defaults, with no JWT or app auth bindings', async () => {
    const testFixture = fixture()
    await consume(300, request(), testFixture.env)

    await expect(runCheckRateLimit(request(), testFixture.env)).resolves.toStrictEqual({ retryAfter: 55 })

    await consume(600, request({ Authorization: 'Bearer token' }), testFixture.env)

    await expect(runCheckRateLimit(request({ Authorization: 'Bearer token' }), testFixture.env)).resolves.toStrictEqual(
      {
        retryAfter: 55,
      },
    )
    expect(testFixture.idFromName).toHaveBeenCalledWith('ip:127.0.0.1')
    expect(testFixture.idFromName).toHaveBeenCalledWith('tok:3c469e9d6c5875d3')
    expect(testFixture.sqlite.prepare('SELECT COUNT(*) AS count FROM rate_limit').get()?.count).toBe(0)
  })

  test('keeps OAuth grant budgets across rotation, distinct grants and IPs separate, and bearer case exact', async () => {
    const testFixture = fixture()
    testFixture.env.RATE_LIMIT_API_MAX = '1'
    testFixture.env.RATE_LIMIT_AUTH_MAX = '1'

    await expect(
      runCheckRateLimit(request({ Authorization: 'Bearer user:grant:first' }), testFixture.env),
    ).resolves.toBeUndefined()
    await expect(
      runCheckRateLimit(request({ Authorization: 'Bearer user:grant:rotated' }), testFixture.env),
    ).resolves.toStrictEqual({
      retryAfter: 55,
    })
    await expect(
      runCheckRateLimit(request({ Authorization: 'Bearer user:other:first' }), testFixture.env),
    ).resolves.toBeUndefined()

    await expectIpBudgets(testFixture.env)
  })

  test('retains configurable windows, rollover, and the retry fallback for an expired returned slot', async () => {
    const testFixture = fixture()
    testFixture.env.RATE_LIMIT_AUTH_MAX = '1'
    testFixture.env.RATE_LIMIT_WINDOW_SECS = '30'
    await runCheckRateLimit(request(), testFixture.env)

    await expect(runCheckRateLimit(request(), testFixture.env)).resolves.toStrictEqual({ retryAfter: 25 })

    testFixture.env.RATE_LIMIT_TEST_NOW_MS = '150000'

    await expect(runCheckRateLimit(request(), testFixture.env)).resolves.toBeUndefined()

    testFixture.increment.mockResolvedValueOnce({ count: 2, slot: 0 })

    await expect(runCheckRateLimit(request(), testFixture.env)).resolves.toStrictEqual({ retryAfter: 30 })
  })

  test('ignores test epochs and clocks in production and shares counter naming across adapters', async () => {
    const testFixture = fixture()
    vi.spyOn(Date, 'now').mockReturnValue(185_000)
    testFixture.env.RATE_LIMIT_TEST_EPOCH = 'epoch'

    expect(rateLimiterObjectName(testFixture.env, 'ip:test')).toBe('epoch|ip:test')

    testFixture.env.ENVIRONMENT = 'production'
    await runCheckRateLimit(request(), testFixture.env)

    expect(testFixture.increment).toHaveBeenCalledWith('ip:127.0.0.1', 60, 185)

    await expectSharedAdapterCounter(testFixture)
  })
})

describe('rate limit storage failures and pruning', () => {
  afterEach(resetRateLimitFixture)

  test('fails open on rejected or stalled DO calls without switching to D1', async () => {
    const testFixture = fixture()
    vi.spyOn(console, 'error').mockImplementation(Function.constVoid)
    // oxlint-disable-next-line rules/require-tagged-error -- A failed Durable Object RPC rejects with a native untagged Error.
    testFixture.increment.mockRejectedValueOnce(new Error('offline'))

    await expect(runCheckRateLimit(request(), testFixture.env)).resolves.toBeUndefined()

    vi.useFakeTimers()
    testFixture.increment.mockReturnValueOnce(Promise.withResolvers<{ count: number; slot: number }>().promise)
    const pending = runCheckRateLimit(request(), testFixture.env)
    await vi.advanceTimersByTimeAsync(LIMITER_TIMEOUT_MS)

    await expect(pending).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    expect(testFixture.sqlite.prepare('SELECT COUNT(*) AS count FROM rate_limit').get()?.count).toBe(0)
  })

  test('preserves D1 transactional increments, rollover and opportunistic pruning', async () => {
    const testFixture = fixture()
    delete testFixture.env.RATE_LIMITER
    testFixture.env.RATE_LIMIT_AUTH_MAX = '1'
    vi.spyOn(console, 'warn').mockImplementation(Function.constVoid)
    vi.spyOn(Date, 'now').mockReturnValue(125_000)
    vi.spyOn(Math, 'random').mockReturnValue(0)
    testFixture.sqlite.exec("INSERT INTO rate_limit (key,count,window_start) VALUES ('stale',1,-1000)")

    await expect(runCheckRateLimit(request(), testFixture.env)).resolves.toBeUndefined()
    await expect(runCheckRateLimit(request(), testFixture.env)).resolves.toStrictEqual({ retryAfter: 55 })
    expect(testFixture.sqlite.prepare('SELECT key, count, window_start FROM rate_limit').all()).toMatchObject([
      { count: 2, key: 'ip:127.0.0.1', window_start: 120 },
    ])

    testFixture.env.RATE_LIMIT_TEST_NOW_MS = '180000'

    await expect(runCheckRateLimit(request(), testFixture.env)).resolves.toBeUndefined()
    expect(testFixture.sqlite.prepare('SELECT count FROM rate_limit').get()?.count).toBe(1)

    await expectBatchFailureOpen(testFixture)
  })

  test.each([
    { roll: 0, pruned: true },
    { roll: 0.5, pruned: false },
  ])('covers PROJ-361: prunes only stale D1 rows when the Core probability roll is $roll', async ({ roll, pruned }) => {
    const testFixture = fixture()
    delete testFixture.env.RATE_LIMITER
    vi.spyOn(console, 'warn').mockImplementation(Function.constVoid)
    vi.spyOn(Date, 'now').mockReturnValue(125_000)
    vi.spyOn(Math, 'random').mockReturnValue(roll)
    testFixture.sqlite.exec("INSERT INTO rate_limit (key,count,window_start) VALUES ('stale-client',1,-1000)")

    await expect(runCheckRateLimit(request(), testFixture.env)).resolves.toBeUndefined()

    expect(
      Predicate.isNullish(testFixture.sqlite.prepare('SELECT key FROM rate_limit WHERE key = ?').get('stale-client')),
    ).toBe(pruned)
    expect(
      testFixture.sqlite.prepare('SELECT key, count, window_start FROM rate_limit WHERE key = ?').get('ip:127.0.0.1'),
    ).toMatchObject({
      count: 1,
      key: 'ip:127.0.0.1',
      window_start: 120,
    })
  })
})

describe('rate limits through the API binding', () => {
  afterEach(resetRateLimitFixture)

  test('shares the same counter between the API HTTP wrapper and another kernel caller', async () => {
    const testFixture = fixture()
    testFixture.env.RATE_LIMIT_AUTH_MAX = '1'
    testFixture.apiEnv.RATE_LIMIT_AUTH_MAX = '1'
    const result = await callApi(request(), testFixture.apiEnv)

    expect(result.status).toBe(200)
    await expect(runCheckRateLimit(request(), testFixture.env)).resolves.toStrictEqual({ retryAfter: 55 })

    const denied = await callApi(request(), testFixture.apiEnv)

    expect(denied.status).toBe(429)
    expect(denied.headers.get('Retry-After')).toBe('55')
    await expect(denied.json()).resolves.toStrictEqual({ error: 'Too Many Requests' })
  })

  test('never lets a caller override production budgets, epochs or clocks through Core', async () => {
    const testFixture = fixture()
    testFixture.env.ENVIRONMENT = 'production'
    testFixture.env.RATE_LIMIT_AUTH_MAX = '1'
    vi.spyOn(Date, 'now').mockReturnValue(185_000)
    const input = { testPolicy: { authMax: '9999', epoch: 'untrusted', nowMs: '0', windowSecs: '1' } }
    const checkLimit = (): Effect.Effect<typeof RateLimitResult.Type, CorePublicError, Digest.Digest> =>
      decodeCoreReply(RateLimitResult, testFixture.handlers.apiCheckRateLimit(input))
    const allowedReply = await runTestEffect(testFixture.handlers.apiCheckRateLimit(input))
    const received = Effect.succeed(allowedReply)
    const wireValue = decodeCoreReply(Schema.Unknown, received)

    await expect(runTestEffect(wireValue)).resolves.toHaveProperty('_tag', 'None')
    await expect(runTestEffect(decodeCoreReply(RateLimitResult, received))).resolves.toStrictEqual(Option.none())
    await expect(runTestEffect(checkLimit())).resolves.toStrictEqual(Option.some({ retryAfter: 55 }))
    expect(testFixture.increment).toHaveBeenCalledWith('ip:127.0.0.1', 60, 185)
    expect(testFixture.idFromName).not.toHaveBeenCalledWith(expect.stringContaining('untrusted'))
  })

  test('retains the D1 fallback through the API without giving the adapter a DB binding', async () => {
    const testFixture = fixture()
    delete testFixture.env.RATE_LIMITER
    vi.spyOn(console, 'warn').mockImplementation(Function.constVoid)
    const { DB: _db, ...withoutDatabase } = { ...testFixture.apiEnv, DB: testFixture.db }

    expect(withoutDatabase).not.toHaveProperty('DB')
    await expect(runTestEffect(apiBumpRateCounter(withoutDatabase, 'authfail:ip:test', 60))).resolves.toBe(1)
    await expect(runTestEffect(apiBumpRateCounter(withoutDatabase, 'authfail:ip:test', 60))).resolves.toBe(2)
    expect(
      testFixture.sqlite.prepare('SELECT count FROM rate_limit WHERE key = ?').get('authfail:ip:test')?.count,
    ).toBe(2)
  })

  test('fails open when the native Core transport fails without exposing its diagnostics', async () => {
    const testFixture = fixture()
    const log = vi.spyOn(console, 'error').mockImplementation(Function.constVoid)
    const env = {
      ...testFixture.apiEnv,
      CORE: {
        ...testFixture.apiEnv.CORE,
        // oxlint-disable-next-line rules/require-tagged-error -- Model a native transport rejection with a private driver diagnostic.
        apiCheckRateLimit: vi.fn<() => Promise<string>>().mockRejectedValue(new Error('private-driver-detail')),
      },
    }
    const response = await callApi(request(), env)

    expect(response.status).toBe(200)
    expect(JSON.stringify(log.mock.calls)).not.toContain('private-driver-detail')
  })

  test('rejects malformed counter requests before touching storage', async () => {
    const testFixture = fixture()
    const invocation = testFixture.handlers.apiBumpRateCounter({ key: 'authfail:ip:test', windowSecs: 0 })
    const decoded = decodeCoreReply(Schema.Number, invocation)
    const result = await runTestEffect(Effect.flip(decoded))

    expect(result.status).toBe(400)
    expect(testFixture.increment).not.toHaveBeenCalled()
    expect(testFixture.sqlite.prepare('SELECT COUNT(*) AS count FROM rate_limit').get()?.count).toBe(0)
  })
})
