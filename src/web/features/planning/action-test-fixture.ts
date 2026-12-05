import type { Types } from 'effect'
import { Effect, Function, Schema } from 'effect'
import { FetchHttpClient } from 'effect/http'
import type { Mock } from 'vite-plus/test'
import { assert, vi } from 'vite-plus/test'

import { runTestEffect } from '#tests/run-effect.ts'
import { registeredDefinition } from '#tests/server-function-registration.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { inMemoryKV, inMemoryR2, testEnvironment } from '@/server/test/resources.ts'
import type { TestEnvironment } from '@/server/test/resources.ts'
import { featureDatabase } from '@/test/feature-fixture.ts'

export { featureDatabase, formData, planningIds } from '@/test/feature-fixture.ts'

interface ActionFixture {
  invoke: <Input extends unknown[], Output>(
    operation: (...input: Input) => Promise<Output>,
    ...input: Input
  ) => Promise<unknown>
  transport: ReturnType<typeof vi.fn<typeof fetch>>
  invalidated: Mock
  env: TestEnvironment
  kv: KVNamespace
  r2: R2Bucket
  oauthKV: KVNamespace
  db: ReturnType<typeof featureDatabase>['db']
  sqlite: ReturnType<typeof featureDatabase>['sqlite']
  close: () => void
}

type InputSchema = Schema.Constraint & Schema.Decoder<unknown>
const decodeActionInput = Function.memoize(Schema.decodeUnknownEffect<InputSchema>)
const actionTuple = Function.memoize(Schema.Tuple<Readonly<InputSchema[]>>)
const decodeTuple = Function.memoize(Schema.decodeUnknownEffect<ReturnType<typeof actionTuple>>)
export const actionFixture = function actionFixture(
  resolve: (url: URL, options?: RequestInit) => unknown = () => {
    assert.fail('Web actions must not use an API transport.')
  },
  origin = 'https://front.example',
  overrides: Partial<TestEnvironment> = {},
): Types.Simplify<ActionFixture> {
  const database = featureDatabase()
  const kv = inMemoryKV()
  const r2 = inMemoryR2()
  const oauthKV = inMemoryKV()
  const env = testEnvironment(database.db, 'owner@example.test', {
    KV: kv,
    R2: r2,
    OAUTH_KV: oauthKV,
    DEFAULT_WORKSPACE_SLUG: 'alpha',
    AUTO_JOIN_ROLE: 'none',
    ...overrides,
    DB: database.db,
  })
  const invalidated = vi.fn()
  const transport = vi.fn<typeof fetch>().mockImplementation(async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    const value = await resolve(url, options)
    return value instanceof Response ? value : Response.json(value)
  })
  const invoke = async function invoke<Input extends unknown[], Output>(
    operation: (...input: Input) => Promise<Output>,
    ...input: Input
  ): Promise<unknown> {
    const definition = registeredDefinition(operation)
    return runTestEffect(
      Effect.gen(function* () {
        const services = yield* makeRequestServices(
          new Request('https://front.example/_effront/functions', {
            headers: { origin },
            method: 'POST',
          }),
          env,
        )
        const args = Schema.isSchema(definition.input)
          ? [yield* decodeActionInput(definition.input)(input[0])]
          : yield* decodeTuple(actionTuple(definition.input))(input)
        const invalidate = services.invalidate.pipe(Effect.tap(() => Effect.sync(invalidated)))
        return yield* definition.handler(...args).pipe(
          Effect.provideService(RequestServices, {
            ...services,
            invalidate,
          }),
        )
      }).pipe(Effect.provide(FetchHttpClient.layer), Effect.provideService(FetchHttpClient.Fetch, transport)),
    )
  }
  return { invoke, transport, invalidated, env, kv, r2, oauthKV, ...database }
}
