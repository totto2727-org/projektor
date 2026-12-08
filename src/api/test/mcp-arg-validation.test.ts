import { beforeAll, describe, expect, test, assert } from '@effect/vitest'
import { Schema, Array, Effect, Predicate } from 'effect'

import { validateToolArgs } from '#api/mcp/validate-args.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { authHeaders, seedFixture, toolError } from './helpers.ts'
import { raiseCatalogRateLimit, inputSchema, rpc } from './mcp/arg-validation-scenario-fixture.ts'
import type { ArgumentSchema } from './mcp/arg-validation-scenario-fixture.ts'
import { seedTestData, mcpFetch, mcpCall } from './mcp/endpoint-fixture.ts'
import { fetchNativeApi, nativeMcpRequest } from './native-fetch.ts'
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
      // oxlint-disable-next-line rules/no-empty-object -- Generate a JSON object with no properties for tools whose object arguments are valid without fields.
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
  const props = tool.inputSchema.properties
  if (Predicate.isNullish(props)) {
    return []
  }
  const required = (tool.inputSchema.required ?? []).filter((key) => Object.hasOwn(props, key))
  const target = required.find((key) => Predicate.isNotNullish(wrongValue(props[key])))
  if (!isNonEmptyText(target)) {
    return []
  }
  const args = Object.fromEntries(
    required.map((key) => [key, key === target ? wrongValue(props[key]) : validValue(props[key])]),
  )
  return [{ name: tool.name, target, args }]
}

const protocolError = Schema.Struct({ error: Schema.Struct({ code: Schema.Number, message: Schema.String }) })

describe('covers PROJ-920: MCP tool arguments are type-checked before the handler runs', () => {
  beforeAll(raiseCatalogRateLimit)

  test('every tool rejects a wrongly-typed required argument with a validation tool error naming it', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const response = await fetchNativeApi(
      `http://localhost/mcp/${testFixture.workspace.id}`,
      nativeMcpRequest('tools/list', undefined, headers),
    )
    const {
      result: { tools },
    } = await readNativeJson(response, catalog)

    expect(tools.length).toBeGreaterThan(50)

    const cases = tools.flatMap((tool) => invalidArgumentCase(tool))

    // Every request is rejected before its handler runs, so these checks do not depend on call order.
    const calls = Effect.forEach(
      cases,
      ({ name, target, args }) =>
        Effect.promise(async () => {
          const res = await rpc(testFixture.workspace.id, headers, { name, arguments: args })
          const err = toolError(res)
          return { name, target, code: err?.code, fieldReported: Predicate.hasProperty(err?.fields, target) }
        }),
      { concurrency: 8 },
    )
    const observations = await runTestEffect(calls)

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

describe('validateToolArgs against the registered input schema', () => {
  const schema: ArgumentSchema = {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['todo', 'done'] },
      assigneeId: { type: 'string', nullable: true },
      labels: { type: 'array', items: { type: 'string' }, maxItems: 2 },
      limit: { type: 'integer', minimum: 1 },
      title: { type: 'string', minLength: 1, maxLength: 5 },
    },
    required: ['status'],
  }

  test('accepts valid args, null for nullable fields, and undeclared extras', () => {
    expect(
      validateToolArgs(schema, {
        status: 'todo',
        // oxlint-disable-next-line unicorn/no-null -- Validate an explicitly nullable assignee in a supplied argument object.
        assigneeId: null,
        labels: ['a'],
        limit: 3,
        // oxlint-disable-next-line unicorn/no-null -- An undeclared extra field must accept an explicit JSON null.
        extra: null,
      }),
    ).toStrictEqual([])
  })

  test('reports enum, item, length, integer and minimum violations with paths', () => {
    const issues = validateToolArgs(schema, {
      status: 'nope',
      labels: ['a', 2, 'c'],
      limit: 1.5,
      title: 'toolong',
    })
    const paths = issues.map((issue) => issue.path).toSorted()

    expect(paths).toStrictEqual(['labels', 'labels[1]', 'limit', 'status', 'title'])
  })

  test('preserves optional nullish values while required fields use property presence and declared type', () => {
    expect(
      // oxlint-disable-next-line unicorn/no-null -- Optional nullish fields must pass validation even when present.
      validateToolArgs(schema, { status: 'done', assigneeId: null, labels: null, title: null, limit: '3' }),
    ).toStrictEqual([])
    expect(validateToolArgs({ properties: { flag: { type: 'boolean' } } }, { flag: 'true' })).toStrictEqual([])
    // oxlint-disable-next-line unicorn/no-null -- Required status is present but violates its declared string type.
    expect(validateToolArgs(schema, { status: null }).map((issue) => issue.path)).toStrictEqual(['status'])
    expect(validateToolArgs(schema, { status: undefined })).toStrictEqual([
      { path: 'status', message: 'must be string, got undefined' },
    ])
    expect(validateToolArgs(schema, { status: 'todo', title: undefined })).toStrictEqual([])
  })

  test('distinguishes a present nullable field from an omitted required key', () => {
    const requiredNullable: ArgumentSchema = {
      type: 'object',
      properties: { value: { type: 'string', nullable: true } },
      required: ['value'],
    }

    // oxlint-disable-next-line unicorn/no-null -- A required nullable key is present, unlike an omitted key.
    expect(validateToolArgs(requiredNullable, { value: null })).toStrictEqual([])
    // oxlint-disable-next-line rules/no-empty-object -- The exact missing-key case distinguishes omission from the explicit null assertion above.
    expect(validateToolArgs(requiredNullable, {})).toStrictEqual([{ path: 'value', message: 'is required' }])
  })

  test('validates optional numeric limits only when supplied', () => {
    expect(validateToolArgs(schema, { status: 'todo', limit: 'ten' }).map((issue) => issue.path)).toStrictEqual([
      'limit',
    ])
    expect(validateToolArgs(schema, { status: 'todo' })).toStrictEqual([])
  })
})

describe('covers MCP endpoint', () => {
  test('returns JSON-RPC error for unknown method', async () => {
    const { headers, workspaceId } = await seedTestData()
    const res = await readNativeJson(
      await mcpFetch({ workspaceId, headers }, { method: 'not/a/method' }),
      protocolError,
    )

    expect(res.error.code).toBe(-32_601)
  })

  test('returns JSON-RPC error for unknown tool', async () => {
    const { headers, workspaceId } = await seedTestData()
    const response = await mcpFetch(
      { workspaceId, headers },
      { method: 'tools/call', params: { name: 'does_not_exist' } },
    )
    const res = await readNativeJson(response, protocolError)

    expect(res.error.code).toBe(-32_602)
    expect(res.error.message).toContain('does_not_exist')
  })

  // PROJ-893: a ValidationError's per-field messages travel in the tool error's
  // `fields` member of a successful JSON-RPC response.
  test('tools/call ValidationError carries Zod issues in the tool error fields', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const res = await mcpCall(workspaceId, { name: 'create_issue', arguments: { projectId, title: 123 } }, headers)
    const err = toolError(res)

    expect(err?.code).toBe('validation')
    expect(isNonEmptyText(err?.message)).toBe(true)
    expect(globalThis.Array.isArray(err?.fields?.title)).toBe(true)
    expect(err?.hint).toContain('title')
  })

  /*
   * A ServiceError with no structured `details` (e.g. a plain not-found)
   * still omits `details` entirely rather than sending it as null.
   */
  test('tools/call error without structured details omits details', async () => {
    const { headers, workspaceId } = await seedTestData()
    const res = await mcpCall(
      workspaceId,
      { name: 'get_issue', arguments: { id: await runTestEffect(fixtureUuid) } },
      headers,
    )
    const err = toolError(res)

    expect(err?.code).toBe('not_found')

    assert(err, 'Expected a tool error')

    expect('details' in err).toBe(false)
  })
})
