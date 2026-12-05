import { CloudflareEnvironment, D1, KV, R2 } from '@alchemy.run/cloudflare'
import { Credentials } from '@distilled.cloud/cloudflare/Credentials'
import { NodeServices } from '@effect/platform-node'
import { Stack, Stage } from 'alchemy'
import { noopSession } from 'alchemy/Report'
import { Data, Effect, Redacted } from 'effect'
import type { FileSystem, Path } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { assert, describe, expect, test } from 'vite-plus/test'

import { runTestEffect } from '#tests/run-effect.ts'

import { deployment } from './worker-graph.ts'

const { accountId, storage } = deployment
const apiToken = Redacted.make('test-only-token')
const identity = { id: 'Storage', fqn: 'Storage', instanceId: 'test' }
const session = { ...noopSession, note: () => Effect.void }

const UnexpectedRequest = Data.TaggedError('UnexpectedRequest')<{ call: string }>
type AdoptionEffect<A, E> = Effect.Effect<
  A,
  E,
  CloudflareEnvironment | Credentials | HttpClient.HttpClient | FileSystem.FileSystem | Path.Path | Stack | Stage
>
interface CloudflareFixture {
  calls: string[]
  run: <A, E>(effect: AdoptionEffect<A, E>) => Promise<A>
}

const fakeCloudflare = function fakeCloudflare(responses: Readonly<Record<string, unknown>>): CloudflareFixture {
  const calls: string[] = []
  const client = HttpClient.make((request, url) => {
    const call = `${request.method} ${url.pathname.replace(`/accounts/${accountId}/`, '')}`
    calls.push(call)
    if (url.origin !== 'https://cloudflare.test' || !Object.hasOwn(responses, call)) {
      return Effect.die(new UnexpectedRequest({ call }))
    }
    return Effect.succeed(
      HttpClientResponse.fromWeb(request, Response.json({ success: true, result: responses[call] })),
    )
  })
  const credentials = Effect.succeed({ type: 'apiToken' as const, apiToken, apiBaseUrl: 'https://cloudflare.test' })
  const environment = Effect.succeed({
    type: 'apiToken' as const,
    apiToken,
    accountId,
    source: { type: 'env' as const },
  })
  const run = async <A, E>(effect: AdoptionEffect<A, E>): Promise<A> =>
    runTestEffect(
      effect.pipe(
        Effect.provide(NodeServices.layer),
        Effect.provideService(Stage, 'production'),
        Effect.provideService(Stack, {
          name: 'storage-adoption',
          stage: 'production',
          resources: {},
          bindings: {},
          actions: {},
        }),
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.provideService(Credentials, credentials),
        Effect.provideService(CloudflareEnvironment, environment),
      ),
    )
  return { run, calls }
}

describe('covers Cloudflare storage adoption', () => {
  test('plans adoption of the existing D1 without SQL and reconciles without recreating it', async () => {
    expect.hasAssertions()
    const { id, name } = storage.database
    const database = { uuid: id, name, read_replication: { mode: 'disabled' } }
    const { run, calls } = fakeCloudflare({
      'GET d1/database': [{ uuid: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', name: `${name}-other` }, database],
      [`GET d1/database/${id}`]: database,
    })
    const props = { name }
    const layer = D1.ProviderLive()
    await run(
      Effect.gen(function* () {
        const provider = yield* D1.Database.Provider
        const read = provider.read?.bind(provider)
        assert.ok(read)
        const diff = provider.diff?.bind(provider)
        assert.ok(diff)
        const output = yield* read({ ...identity, olds: props, output: undefined })
        expect(output?.databaseId).toBe(id)
        expect(
          yield* diff({ ...identity, olds: props, news: props, output, oldBindings: [], newBindings: [] }),
        ).toBeUndefined()
        expect(calls).toStrictEqual(['GET d1/database'])
        const reconciled = yield* provider.reconcile({
          ...identity,
          olds: undefined,
          news: props,
          output,
          session,
          bindings: [],
        })
        expect(reconciled.databaseId).toBe(id)
      }).pipe(Effect.provide(layer)),
    )
    expect(calls).toStrictEqual(['GET d1/database', `GET d1/database/${id}`])
  })
})

describe('existing Cloudflare namespace and bucket adoption', () => {
  test.each([storage.cache, storage.oauth])('adopts KV namespace $title by exact title', async ({ id, title }) => {
    expect.hasAssertions()
    const path = 'storage/kv/namespaces'
    const namespaces = [storage.cache, storage.oauth]
    const { run, calls } = fakeCloudflare({
      [`GET ${path}`]: namespaces,
      [`GET ${path}/${id}`]: { id, title },
    })
    const props = { title }
    const layer = KV.ProviderLive()
    await run(
      Effect.gen(function* () {
        const provider = yield* KV.Namespace.Provider
        const read = provider.read?.bind(provider)
        assert.ok(read)
        const output = yield* read({ ...identity, olds: props, output: undefined })
        expect(output?.namespaceId).toBe(id)
        const reconciled = yield* provider.reconcile({
          ...identity,
          olds: undefined,
          news: props,
          output,
          session,
          bindings: [],
        })
        expect(reconciled.namespaceId).toBe(id)
      }).pipe(Effect.provide(layer)),
    )
    expect(calls).toStrictEqual([`GET ${path}`, `GET ${path}/${id}`])
  })

  test('reconciles an existing private R2 bucket with matching settings without writes', async () => {
    expect.hasAssertions()
    const { name } = storage.files
    const path = `r2/buckets/${name}`
    const rule = {
      id: 'Default Multipart Abort Rule',
      abortMultipartUploadsTransition: { condition: { type: 'Age' as const, maxAge: 604_800 } },
    }
    const { run, calls } = fakeCloudflare({
      [`GET ${path}`]: { name, storage_class: 'Standard', jurisdiction: 'default', location: 'APAC' },
      [`GET ${path}/domains/custom`]: { domains: [] },
      [`GET ${path}/domains/managed`]: { bucketId: 'existing-bucket', domain: 'existing.r2.dev', enabled: false },
      [`GET ${path}/cors`]: { rules: [] },
      [`GET ${path}/lifecycle`]: { rules: [{ ...rule, enabled: true, conditions: {} }] },
    })
    const props = { name, publicAccess: false, lifecycleRules: [rule] }
    const layer = R2.ProviderLive()
    await run(
      Effect.gen(function* () {
        const provider = yield* R2.Bucket.Provider
        const read = provider.read?.bind(provider)
        assert.ok(read)
        const output = yield* read({ ...identity, olds: props, output: undefined })
        expect(output?.bucketName).toBe(name)
        const reconciled = yield* provider.reconcile({
          ...identity,
          olds: undefined,
          news: props,
          output,
          session,
          bindings: [],
        })
        expect(reconciled).toMatchObject({
          accountId,
          bucketName: name,
          jurisdiction: 'default',
          storageClass: 'Standard',
        })
        expect(reconciled.publicDomain).toBeUndefined()
      }).pipe(Effect.provide(layer)),
    )
    expect(calls.filter((call) => call === `GET ${path}`)).toHaveLength(2)
    expect(calls.every((call) => call.startsWith('GET '))).toBe(true)
  })
})
