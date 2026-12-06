import { Schema } from 'effect'
import { makeCoreClient } from 'projektor/core-client'
import { assert, describe, expect, test } from 'vite-plus/test'

import { createCoreFixtureSession } from '#api/test/fixture-api.ts'
import { seedFixture, seedToken } from '#api/test/helpers.ts'
import type { CoreRpcShape } from '#core/contract.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'

const Principal = Schema.Literals(['reader', 'noRead', 'unknownToken'])
const Input = Schema.Union([
  Schema.Struct({ principal: Principal, operation: Schema.Literal('index') }),
  Schema.Struct({ principal: Principal, operation: Schema.Literal('book'), input: Schema.String }),
  Schema.Struct({ principal: Principal, operation: Schema.Literal('workflow'), input: Schema.optional(Schema.Json) }),
])
const decode = Schema.decodeEffect(Schema.fromJsonString(Input))
const source = import.meta.glob<string>('./library-requests.tmp.ndjson', {
  query: '?raw',
  eager: true,
  import: 'default',
})
const load = (): string[] => {
  const text = source['./library-requests.tmp.ndjson']
  assert.isString(text)
  return text.trim().split('\n')
}
type Fixture = Readonly<{ client: CoreRpcShape; tokens: Record<typeof Principal.Type, string> }>
const fixture = async (): Promise<Fixture> => {
  const { workspace, user } = await seedFixture()
  const reader = await seedToken(workspace.id, user.id, { scopes: ['read'] })
  const noRead = await seedToken(workspace.id, user.id, { scopes: [] })
  const binding = await createCoreFixtureSession({ ENVIRONMENT: 'production' })
  return { tokens: { reader, noRead, unknownToken: 'tok_fixture-absent' }, client: makeCoreClient(binding) }
}
const invoke = async (data: Fixture, input: typeof Input.Type): Promise<string> => {
  const actor = { requestUrl: 'https://api.test/api/workflow', method: 'GET', bearer: data.tokens[input.principal] }
  switch (input.operation) {
    case 'book': {
      return runTestEffect(data.client.apiGetPlaybook(actor, input.input))
    }
    case 'index': {
      return runTestEffect(data.client.apiListPlaybooks(actor))
    }
    case 'workflow': {
      return runTestEffect(data.client.apiGetWorkflow(actor, input.input))
    }
    default: {
      return assert.fail('Unknown operation')
    }
  }
}
const emit = (wire: string): void => {
  // oxlint-disable-next-line no-console -- A separate reference consumes the actual native response payload.
  console.log(`PROJEKTOR_LIBRARY ${wire}`)
}

describe('release library', () => {
  test('reports named Core replies without receiving the expected values', async () => {
    expect.hasAssertions()
    const requests = load()
    expect(requests).not.toStrictEqual([])
    const data = await fixture()
    await runInOrder(requests, async (request): Promise<void> => {
      const input = await runTestEffect(decode(request))
      emit(await invoke(data, input))
    })
  })
})
