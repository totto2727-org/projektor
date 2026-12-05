import { OAuthProvider } from '@cloudflare/workers-oauth-provider'
import { Data, Iterable, Predicate } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { providerOptions } from '#contracts/oauth-provider.ts'
import { OAUTH_PURGE_STATE_KEY, purgeOAuthPage } from '#core/api/oauth-purge.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { parseStoredJson } from '#tests/kv-json.ts'
import { runTestEffect, runIndexedInOrder, runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'

class KvFault extends Data.TaggedError('KvFault')<{ message: string }> {}
interface MemoryNamespace {
  values: Map<string, string>
  scans: { prefix: string; cursor?: string }[]
  namespace: KVNamespace
  failGet: (key?: string) => void
  failPut: (value: boolean) => void
}
const memoryNamespace = function memoryNamespace(): MemoryNamespace {
  const values = new Map<string, string>()
  const scans: { prefix: string; cursor?: string }[] = []
  const faults: { readKey?: string; put: boolean } = { put: false }
  const namespace = {
    // oxlint-disable-next-line typescript/require-await -- read faults must reject the KV promise.
    async get(key: string, options?: string | { type?: string }) {
      if (key === faults.readKey) {
        throw new KvFault({ message: 'Injected KV read failure' })
      }
      const value = values.get(key)
      if (Predicate.isNullish(value)) {
        // oxlint-disable-next-line unicorn/no-null -- KVNamespace.get resolves to null for a missing key.
        return null
      }
      const type = Predicate.isString(options) ? options : options?.type
      return type === 'json' ? parseStoredJson(value) : value
    },
    // oxlint-disable-next-line typescript/require-await -- checkpoint faults must reject the KV promise.
    async put(key: string, value: string) {
      if (faults.put) {
        throw new KvFault({ message: 'Injected KV checkpoint failure' })
      }
      values.set(key, value)
    },
    // oxlint-disable-next-line typescript/require-await -- native KV returns a promise after deleting the key.
    async delete(key: string) {
      values.delete(key)
    },
    // oxlint-disable-next-line typescript/require-await -- the SDK consumes a promised KV cursor page.
    async list(options?: KVNamespaceListOptions) {
      const prefix = options?.prefix ?? ''
      scans.push({ prefix, cursor: options?.cursor ?? undefined })
      const cursor = options?.cursor ?? ''
      const names = [...values.keys()]
        .filter((key) => key.startsWith(prefix) && (!isNonEmptyText(cursor) || key > cursor))
        .toSorted()
      const selected = names.slice(0, options?.limit ?? 1000)
      const complete = selected.length === names.length
      return {
        keys: selected.map((name) => ({ name })),
        list_complete: complete,
        cursor: complete ? '' : selected.at(-1),
        // oxlint-disable-next-line unicorn/no-null -- KV listing has no cache status for this in-memory namespace.
        cacheStatus: null,
      }
    },
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The provider requires KVNamespace including streams and bulk reads; purge uses only these four text/JSON operations.
  const providerNamespace = namespace as unknown as KVNamespace
  return {
    values,
    scans,
    namespace: providerNamespace,
    failGet(key?: string) {
      faults.readKey = key
    },
    failPut(value: boolean) {
      faults.put = value
    },
  }
}

interface PurgeFixture {
  storage: MemoryNamespace
  checkpoints: MemoryNamespace
  put: (key: string, value: unknown) => Map<string, string>
  grant: (id: string, userId?: string, extra?: Record<string, unknown>) => Map<string, string>
  state: () => ReturnType<typeof parseStoredJson>
  run: () => ReturnType<typeof purgeOAuthPage>
}
const fixture = function fixture(): PurgeFixture {
  const storage = memoryNamespace()
  const checkpoints = memoryNamespace()
  const provider = new OAuthProvider(
    providerOptions<{ OAUTH_KV: KVNamespace }>({ fetch: () => new Response('Not found', { status: 404 }) }),
  )
  const purgeEnv = { OAUTH_KV: storage.namespace, KV: checkpoints.namespace }
  const put = (key: string, value: unknown): Map<string, string> => storage.values.set(key, JSON.stringify(value))
  put('client:client', { clientId: 'client' })
  const grant = (id: string, userId = 'u', extra: Record<string, unknown> = {}): Map<string, string> =>
    put(`grant:${userId}:${id}`, { id, userId, clientId: 'client', ...extra })
  const state = (): ReturnType<typeof parseStoredJson> =>
    parseStoredJson(checkpoints.values.get(OAUTH_PURGE_STATE_KEY) ?? 'null')
  return {
    storage,
    checkpoints,
    put,
    grant,
    state,
    run: purgeOAuthPage.bind(undefined, purgeEnv, provider),
  }
}

const seedPaginatedTokens = function seedPaginatedTokens(testFixture: PurgeFixture): void {
  Iterable.forEach(Iterable.range(0, 405 - 1), (index): void => {
    const id = String(index).padStart(3, '0')
    testFixture.grant(id)
    testFixture.put(`token:u:000:${id}`, { userId: 'u', grantId: '000' })
  })
  testFixture.grant('expired', 'z', { expiresAt: 1 })
  testFixture.grant('orphan', 'z', { clientId: 'deleted-client' })
  testFixture.put('token:z:expired:access', { userId: 'z', grantId: 'expired' })
  testFixture.put('token:z:missing:access', { userId: 'z', grantId: 'missing' })
}

const drainGrantPages = async function drainGrantPages(testFixture: PurgeFixture): Promise<void> {
  const first = await testFixture.run()
  expect(first).toMatchObject({ done: false, grantsChecked: 200, phase: 'grants' })
  expect(testFixture.state()).toStrictEqual({ cursor: 'grant:u:199', phase: 'grants' })
  const result = await testFixture.run()
  expect(result.grantsChecked).toBe(200)
  await expect(testFixture.run()).resolves.toMatchObject({ grantsPurged: 2, nextPhase: 'tokens', phase: 'grants' })
  const obsoleteKeys = ['grant:z:expired', 'grant:z:orphan', 'token:z:expired:access']
  expect(obsoleteKeys.filter((key) => testFixture.storage.values.has(key))).toStrictEqual([])
}

const seedNativeGrantPages = async function seedNativeGrantPages(
  clientId: string,
  userId: string,
  keys: string[],
): Promise<void> {
  await runIndexedInOrder(202, async (index): Promise<void> => {
    const id = String(index).padStart(3, '0')
    const key = `grant:${userId}:${id}`
    keys.push(key)
    await env.OAUTH_KV.put(key, JSON.stringify({ id, userId, clientId, ...(index === 201 ? { expiresAt: 1 } : {}) }))
  })
}

const seedRetryGrantPage = function seedRetryGrantPage(testFixture: PurgeFixture): void {
  Iterable.forEach(Iterable.range(0, 204), (index) => {
    testFixture.grant(String(index).padStart(3, '0'), 'u', index === 201 ? { expiresAt: 1 } : {})
  })
}
describe('official OAuth cleanup durable pagination — native cursors and phase progression', () => {
  test('resumes an opaque native KV cursor and reaches a late expired grant', async () => {
    const clientId = `purge-${await runTestEffect(fixtureUuid)}`
    const userId = `purge-${await runTestEffect(fixtureUuid)}`
    const keys = [`client:${clientId}`]
    const provider = new OAuthProvider(
      providerOptions<{ OAUTH_KV: KVNamespace }>({ fetch: () => new Response('Not found', { status: 404 }) }),
    )
    try {
      await env.KV.delete(OAUTH_PURGE_STATE_KEY)
      await env.OAUTH_KV.put(keys[0], JSON.stringify({ clientId }))
      await seedNativeGrantPages(clientId, userId, keys)
      await expect(purgeOAuthPage(env, provider)).resolves.toMatchObject({ grantsChecked: 200, phase: 'grants' })
      const checkpoint = await env.KV.get(OAUTH_PURGE_STATE_KEY, 'json')
      const opaqueCursor: unknown = expect.any(String)
      expect(checkpoint).toMatchObject({ cursor: opaqueCursor, phase: 'grants' })
      await expect(purgeOAuthPage(env, provider)).resolves.toMatchObject({ grantsPurged: 1, nextPhase: 'tokens' })
      const expired = await env.OAUTH_KV.get(`grant:${userId}:201`)
      const live = await env.OAUTH_KV.get(`grant:${userId}:000`)
      const storedGrant: unknown = expect.any(String)
      // oxlint-disable-next-line unicorn/no-null -- Native KV must return null for the revoked grant and retain the live grant JSON string.
      expect({ expired, live }).toStrictEqual({ expired: null, live: storedGrant })
      await expect(purgeOAuthPage(env, provider)).resolves.toMatchObject({ done: true, phase: 'tokens' })
    } finally {
      await runInOrder(keys, async (key): Promise<void> => {
        await env.OAUTH_KV.delete(key)
      })
      await env.KV.delete(OAUTH_PURGE_STATE_KEY)
    }
  })

  test('passes more than 200 live grants and tokens without starving either phase', async () => {
    const testFixture = fixture()
    seedPaginatedTokens(testFixture)
    await drainGrantPages(testFixture)
    const grantScans = testFixture.storage.scans.filter((scan) => scan.prefix === 'grant:').length
    await expect(testFixture.run()).resolves.toMatchObject({ done: false, phase: 'tokens', tokensChecked: 200 })
    await expect(testFixture.run()).resolves.toMatchObject({ done: false, phase: 'tokens', tokensChecked: 200 })
    await expect(testFixture.run()).resolves.toMatchObject({ done: true, phase: 'tokens', tokensPurged: 1 })
    expect(testFixture.storage.scans.filter((scan) => scan.prefix === 'grant:')).toHaveLength(grantScans)
    expect({
      orphan: testFixture.storage.values.has('token:z:missing:access'),
      live: testFixture.storage.values.has('token:u:000:404'),
      checkpoint: testFixture.state(),
    }).toStrictEqual({ orphan: false, live: true, checkpoint: { phase: 'grants' } })
  })
})

describe('official OAuth cleanup durable pagination — fault recovery and revocation budget', () => {
  test('does not advance a saved cursor when an item in the next page fails', async () => {
    const testFixture = fixture()
    seedRetryGrantPage(testFixture)
    testFixture.grant('expired', 'z', { expiresAt: 1 })
    await testFixture.run()
    const before = testFixture.state()
    testFixture.storage.failGet('grant:u:202')
    await expect(testFixture.run()).rejects.toThrow('Injected KV read failure')
    expect(testFixture.state()).toStrictEqual(before)
    expect({
      revoked: testFixture.storage.values.has('grant:u:201'),
      pending: testFixture.storage.values.has('grant:z:expired'),
    }).toStrictEqual({ revoked: false, pending: true })
    testFixture.storage.failGet()
    await expect(testFixture.run()).resolves.toMatchObject({ grantsPurged: 1, nextPhase: 'tokens' })
    expect(testFixture.storage.values.has('grant:z:expired')).toBe(false)
  })

  test('retries a page safely when persisting its checkpoint fails after revocation', async () => {
    const testFixture = fixture()
    testFixture.grant('expired', 'z', { expiresAt: 1 })
    testFixture.checkpoints.failPut(true)
    await expect(testFixture.run()).rejects.toThrow('Injected KV checkpoint failure')
    expect(testFixture.state()).toBeNull()
    expect(testFixture.storage.values.has('grant:z:expired')).toBe(false)
    testFixture.checkpoints.failPut(false)
    await expect(testFixture.run()).resolves.toMatchObject({ grantsPurged: 0, nextPhase: 'tokens' })
  })

  test('bounds nested SDK revocation calls without advancing past a partially processed grant', async () => {
    const testFixture = fixture()
    testFixture.grant('expired', 'z', { expiresAt: 1 })
    Iterable.forEach(Iterable.range(0, 850 - 1), (index): void => {
      testFixture.put(`token:z:expired:${index}`, { userId: 'z', grantId: 'expired' })
    })
    await expect(testFixture.run()).rejects.toThrow('OAuth purge KV call budget exhausted')
    expect(testFixture.state()).toBeNull()
    expect(testFixture.storage.values.has('grant:z:expired')).toBe(true)
    await expect(testFixture.run()).resolves.toMatchObject({ grantsPurged: 1, nextPhase: 'tokens' })
    expect([...testFixture.storage.values.keys()].some((key) => key.startsWith('token:z:expired:'))).toBe(false)
  })
})
