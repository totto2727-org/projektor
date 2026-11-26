import { Iterable, Effect, Function, Schema } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { afterEach, vi } from 'vite-plus/test'

import { runTestEffect } from '#tests/run-effect.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { inMemoryKV, inMemoryR2, testEnvironment } from '@/server/test/resources.ts'
import type { TestEnvironment } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

type InputSchema = Schema.Constraint & Schema.Decoder<unknown>
interface Definition {
  input: InputSchema | Readonly<InputSchema[]>
  handler: (...input: unknown[]) => Effect.Effect<unknown, unknown, RequestServices>
}
const decodeActionInput = Function.memoize(Schema.decodeUnknownEffect<InputSchema>)
const actionTuple = Function.memoize(Schema.Tuple<Readonly<InputSchema[]>>)
const definitions = vi.hoisted(() => new WeakMap<object, Definition>())
/** Capture only framework registration. Real schemas, browser authentication and commands run. */
vi.mock('../../effront', () => ({
  EFFRONT: {
    ServerFn: {
      make: (definition: Definition) => {
        const callable = (): Promise<never> => Promise.reject(new Error('Use the maintained action test boundary.'))
        definitions.set(callable, definition)
        return callable
      },
    },
  },
}))
vi.mock('@effront/core/workers', async () => {
  const { Effect: fixtureEffect } = await import('effect')
  return {
    getWorkersRequestContext: () => fixtureEffect.die('Host context is not used by feature action tests.'),
  }
})
const databases: ReturnType<typeof createTestDatabase>[] = []
afterEach(() => {
  Iterable.forEach(databases.splice(0), (database) => {
    database.close()
  })
})

/**
 * Shared page/action fixtures execute every read against the fully migrated real schema.
 *
 * @returns {ReturnType<typeof featureDatabase>} The migrated test database seeded with planning entities and registered for teardown.
 */
export const featureDatabase = function featureDatabase() {
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
		INSERT INTO users (id,email,name,created_at) VALUES ('u1','owner@example.test','Owner',1);
		INSERT INTO workspaces (id,name,slug,created_at) VALUES ('w1','Alpha','alpha',1), ('w2','Beta','beta',1);
		INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w1','u1','owner',1);
		INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES
			('p1','w1','Project','PROJ','project',1,1), ('other','w1','Other','OTHER','other',1,1),
			('foreign','w2','Foreign','FOREIGN','foreign',1,1);
		INSERT INTO sprints (id,workspace_id,project_id,name,status,created_at,updated_at) VALUES
			('s1','w1','p1','Sprint','planned',1,1), ('s2','w1','p1','Next sprint','planned',2,2),
			('foreign-sprint','w2','foreign','Private sprint','planned',1,1);
    CREATE VIRTUAL TABLE issues_fts USING fts5(issue_id UNINDEXED, workspace_id UNINDEXED, title, body);
    CREATE VIRTUAL TABLE wiki_fts USING fts5(page_id UNINDEXED, workspace_id UNINDEXED, title, content, tags);
	`)
  return database
}

export const planningIds = {
  project: '00000000-0000-4000-8000-000000000001',
  source: '00000000-0000-4000-8000-000000000002',
  target: '00000000-0000-4000-8000-000000000003',
}

export const actionFixture = function actionFixture(
  resolve: (url: URL, options?: RequestInit) => unknown = () => {
    throw new Error('Web actions must not use an API transport.')
  },
  origin = 'https://front.example',
  overrides: Partial<TestEnvironment> = {},
) {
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
  const invoke = function invoke<Input extends unknown[], Output>(
    operation: (...input: Input) => Promise<Output>,
    ...input: Input
  ): Promise<unknown> {
    const definition = definitions.get(operation)
    if (!definition) {
      throw new Error('Unregistered feature ServerFn.')
    }
    return runTestEffect(
      Effect.gen(function* () {
        const services = yield* makeRequestServices(
          new Request('https://front.example/_effront/functions', {
            headers: { origin },
            method: 'POST',
          }),
          env,
        )
        const spread = Array.isArray(definition.input)
        const schema = spread ? actionTuple(definition.input as InputSchema[]) : (definition.input as InputSchema)
        const value = yield* decodeActionInput(schema)(spread ? input : input[0])
        return yield* (spread ? definition.handler(...(value as unknown[])) : definition.handler(value)).pipe(
          Effect.provideService(RequestServices, {
            ...services,
            invalidate: services.invalidate.pipe(Effect.tap(() => Effect.sync(invalidated))),
          }),
        )
      }).pipe(Effect.provide(FetchHttpClient.layer), Effect.provideService(FetchHttpClient.Fetch, transport)),
    )
  }
  return { invoke, transport, invalidated, env, kv, r2, oauthKV, ...database }
}

/**
 * Native action test boundary uses the browser's actual submitted fields.
 *
 * @param {Record<string, string | number>} values The named form field values a browser would submit.
 * @returns {FormData} The form with numeric values converted to strings.
 */
export const formData = function formData(values: Record<string, string | number>): FormData {
  const data = new FormData()
  Iterable.forEach(Object.entries(values), ([name, value]) => {
    data.set(name, String(value))
  })
  return data
}
