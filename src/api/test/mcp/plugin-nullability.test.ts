import { beforeAll, describe, expect, test } from 'vite-plus/test'

import { pluginRegistry } from '#api/plugins/registry.ts'
import { authHeaders, seedFixture, toolError } from '#api/test/helpers.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { raiseCatalogRateLimit, rpc } from './arg-validation-scenario-fixture.ts'

describe('covers PROJ-920: MCP tool arguments are type-checked before the handler runs', () => {
  beforeAll(raiseCatalogRateLimit)

  test('passes undeclared explicit null through plugin tools while validating declared nullability', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const pluginId = `null-argument-${await runTestEffect(fixtureUuid)}`
    const toolName = `${pluginId}-tool`
    const received: unknown[] = []

    pluginRegistry.register({
      id: pluginId,
      name: 'Null argument test',
      version: '1',
      mcpTools: [
        {
          name: toolName,
          description: 'Test JSON argument handling',
          inputSchema: {
            type: 'object',
            properties: {
              nullableValue: { type: 'string', nullable: true },
              stringValue: { type: 'string' },
              requiredString: { type: 'string' },
            },
            required: ['requiredString'],
          },
          // oxlint-disable-next-line typescript/require-await -- Plugin tool handlers return a Promise, including this recorder that echoes the received arguments.
          async handler(input) {
            received.push(input)
            return input
          },
        },
      ],
    })
    pluginRegistry.enableForWorkspace(testFixture.workspace.id, pluginId)

    // oxlint-disable-next-line unicorn/no-null -- The plugin must receive declared nullable, optional and undeclared keys with explicit JSON null values.
    const explicitValues = { requiredString: 'set', nullableValue: null, stringValue: null, extra: null }
    const accepted = await rpc(testFixture.workspace.id, headers, {
      name: toolName,
      arguments: explicitValues,
    })
    expect(toolError(accepted)).toBeUndefined()
    expect(received).toStrictEqual([explicitValues])

    const rejected = await rpc(testFixture.workspace.id, headers, {
      name: toolName,
      // oxlint-disable-next-line unicorn/no-null -- A required nonnullable string must reject explicit JSON null before invoking the plugin.
      arguments: { requiredString: null },
    })
    expect(toolError(rejected)?.code).toBe('validation')
    expect(received).toHaveLength(1)
  })
})
