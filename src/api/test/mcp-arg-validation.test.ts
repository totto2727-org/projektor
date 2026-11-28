import { Schema, Array, Iterable, Predicate } from 'effect'
import { beforeAll, describe, expect, test } from 'vite-plus/test'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { authHeaders, seedFixture, toolError } from './helpers.ts'
import { raiseCatalogRateLimit, inputSchema, rpc } from './mcp/arg-validation-scenario-fixture.ts'
import type { ArgumentSchema } from './mcp/arg-validation-scenario-fixture.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'

const schemaType = function schemaType(schema: ArgumentSchema): string | undefined {
  const type: unknown = globalThis.Array.isArray(schema.type) ? schema.type[0] : schema.type
  return Predicate.isString(type) ? type : undefined
}

const validValue = function validValue(schema: ArgumentSchema): unknown {
  if (globalThis.Array.isArray(schema.enum) && Array.isArrayNonEmpty(schema.enum)) {
    return schema.enum[0]
  }
  switch (schemaType(schema) ?? 'unknown') {
    case 'string': {
      return 'x'.repeat(Math.max(1, Predicate.isNumber(schema.minLength) ? schema.minLength : 1))
    }
    case 'number':
    case 'integer': {
      return Predicate.isNumber(schema.minimum) ? schema.minimum : 1
    }
    case 'boolean': {
      return true
    }
    case 'array': {
      return []
    }
    case 'object': {
      return {}
    }
    default: {
      return 'x'
    }
  }
}

const wrongValue = function wrongValue(schema: ArgumentSchema): unknown {
  switch (schemaType(schema) ?? 'unknown') {
    case 'string': {
      return 42
    }
    case 'number':
    case 'integer': {
      return 'ten'
    }
    case 'boolean': {
      return 'yes'
    }
    case 'array':
    case 'object': {
      return 'not-a-container'
    }
    default: {
      return undefined
    }
  }
}
const catalogTool = Schema.Struct({ name: Schema.String, inputSchema })
const catalog = Schema.Struct({ result: Schema.Struct({ tools: Schema.Array(catalogTool) }) })
const invalidArgumentCase = function invalidArgumentCase(
  tool: typeof catalogTool.Type,
): { name: string; target: string; args: Record<string, unknown> }[] {
  const props = tool.inputSchema.properties ?? {}
  const required = (tool.inputSchema.required ?? []).filter((key) => Object.hasOwn(props, key))
  const target = required.find((key) => Predicate.isNotNullish(wrongValue(props[key])))
  if (!isNonEmptyText(target)) {
    return []
  }
  const args: Record<string, unknown> = {}
  Iterable.forEach(required, (key) => {
    args[key] = validValue(props[key])
  })
  args[target] = wrongValue(props[target])
  return [{ name: tool.name, target, args }]
}

describe('covers PROJ-920: MCP tool arguments are type-checked before the handler runs', () => {
  beforeAll(raiseCatalogRateLimit)

  test('every tool rejects a wrongly-typed required argument with a validation tool error naming it', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const response = await fetchNativeApi(
      `http://localhost/mcp/${testFixture.workspace.id}`,
      requestOptionsWithBody(
        'POST',
        headers,
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      ),
    )
    const {
      result: { tools },
    } = await readNativeJson(response, catalog)
    expect(tools.length).toBeGreaterThan(50)
    const cases = tools.flatMap((tool) => invalidArgumentCase(tool))

    const observations: { name: string; target: string; code: string | undefined; fieldReported: boolean }[] = []
    await runInOrder(cases, async ({ name, target, args }): Promise<void> => {
      const res = await rpc(testFixture.workspace.id, headers, { name, arguments: args })
      const err = toolError(res)
      observations.push({ name, target, code: err?.code, fieldReported: Predicate.hasProperty(err?.fields, target) })
    })
    expect(cases.length).toBeGreaterThan(50)
    expect(observations).toStrictEqual(
      cases.map(({ name, target }) => ({ name, target, code: 'validation', fieldReported: true })),
    )
  })

  test('puts the failing field in fields like a service ValidationError', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const res = await rpc(testFixture.workspace.id, headers, {
      name: 'get_issue',
      arguments: { id: 42 },
    })
    const err = toolError(res)
    expect(err?.code).toBe('validation')
    expect(err?.fields).toHaveProperty('id.0', expect.stringMatching(/must be string/u))
  })

  test('rejects explicit null for a required nonnullable field at the MCP boundary', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const res = await rpc(testFixture.workspace.id, headers, {
      name: 'get_issue',
      // oxlint-disable-next-line unicorn/no-null -- A required nonnullable tool ID must reject JSON null before the handler runs.
      arguments: { id: null },
    })
    const err = toolError(res)
    expect(err?.code).toBe('validation')
    expect(err?.fields).toHaveProperty('id.0', expect.stringContaining('null'))
  })
})
