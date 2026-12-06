import { assert, describe, expect, test, vi } from '@effect/vitest'
import { Effect, Schema } from 'effect'

import type { CoreEnvironment } from '#core/environment.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { createTestDatabase } from '@/test/database.ts'

// Observe only the chosen encoder, never evaluate the business effect supplied to it.
vi.doMock(import('#core/contract.ts'), async (original) => ({
  ...(await original()),
  coreReply: (name: string, success: Schema.Top) => {
    const schema = Schema.toJsonSchemaDocument(Schema.toCodecJson(success))
    return Effect.succeed(JSON.stringify({ name, schema }))
  },
}))
const { makeApiCoreHandlers } = await import('#core/api/operations.ts')
const { makeWebCoreHandlers } = await import('#core/web/operations.ts')
const { createTestResources } = await import('@/server/test/resources.ts')
const decodeSelection = Schema.decodeEffect(Schema.fromJsonString(Schema.Struct({ name: Schema.String })))
const emit = (wire: string): void => {
  // oxlint-disable-next-line no-console -- Emit the selected codec for the offline IDL comparison.
  console.log(`PROJEKTOR_REPLY_SCHEMA ${wire}`)
}
const request = { url: 'https://fixture.invalid/', method: 'GET', headers: [] }
const placeholder = { ...request, request }
const args = Array.from({ length: 8 }, () => placeholder)
const noBindings = (env: CoreEnvironment): CoreEnvironment =>
  new Proxy(env, {
    get: (_target, key): never => assert.fail(`Schema selection attempted to acquire ${String(key)}`),
  })

describe('private Core contract', () => {
  test('records each selected codec without running its operation', async () => {
    expect.hasAssertions()
    const database = createTestDatabase()
    try {
      const { KV, OAUTH_KV, R2 } = createTestResources()
      const source = Effect.succeed(
        noBindings({
          DB: database.db,
          KV,
          OAUTH_KV,
          R2,
          ENVIRONMENT: 'development',
          CF_ACCESS_TEAM_DOMAIN: '',
          CF_ACCESS_AUDIENCE: '',
        }),
      )
      const methods = { ...makeApiCoreHandlers(source), ...makeWebCoreHandlers(source) }
      await Promise.all(
        Object.entries(methods).map(async ([name, method]) => {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only this recorder supplies placeholder arguments to heterogeneous methods. The final encoder is mocked and its input business Effect never runs.
          const probe = method as (...input: unknown[]) => ReturnType<typeof method>
          const wire = await runTestEffect(probe(...args))
          const selected = await runTestEffect(decodeSelection(wire))
          expect(selected.name).toBe(name)
          emit(wire)
        }),
      )
    } finally {
      database.close()
    }
  })
})
