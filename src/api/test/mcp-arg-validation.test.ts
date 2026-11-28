import { Schema, Array, Iterable, Predicate } from 'effect'
import { afterAll, beforeAll, describe, expect, test } from 'vite-plus/test'

import { validateToolArgs } from '#api/mcp/validate-args.ts'
import { pluginRegistry } from '#api/plugins/registry.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture, seedProject, seedGroupGrant, toolError } from './helpers.ts'
import type { McpToolRequest } from './native-fetch.ts'
import { fetchNativeMcpTool, fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'

/*
 * PROJ-920: MCP arguments are validated against each tool's inputSchema (types, enums,
 * lengths, required) before the handler runs, so a wrongly-typed argument is a validation
 * tool error naming the field — never a handler crash surfacing as an internal error.
 */

type ArgumentSchema = Record<string, unknown>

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

const propertySchema = Schema.Record(Schema.String, Schema.Unknown)
const inputSchema = Schema.Struct({
  properties: Schema.optional(Schema.Record(Schema.String, propertySchema)),
  required: Schema.optional(Schema.Array(Schema.String)),
})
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
const rpc = async function rpc(
  workspaceId: string,
  headers: Record<string, string>,
  params: McpToolRequest,
): Promise<unknown> {
  const response = await fetchNativeMcpTool(workspaceId, params, headers)
  return response.json()
}
describe('covers PROJ-920: MCP tool arguments are type-checked before the handler runs', () => {
  const prevMax = env.RATE_LIMIT_API_MAX
  beforeAll(() => {
    // One call per tool below
    env.RATE_LIMIT_API_MAX = '10000'
  })

  afterAll(() => {
    env.RATE_LIMIT_API_MAX = prevMax
  })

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
    const failures: string[] = []
    await runInOrder(cases, async ({ name, target, args }): Promise<void> => {
      const res = await rpc(testFixture.workspace.id, headers, { name, arguments: args })
      const err = toolError(res)
      if (err?.code !== 'validation' || !err.fields || !(target in err.fields)) {
        failures.push(`${name}.${target}: ${err?.code ?? 'ok'} ${err?.message ?? ''}`)
      }
    })
    expect(cases.length).toBeGreaterThan(50)
    expect(failures).toStrictEqual([])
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
      arguments: { id: null },
    })
    const err = toolError(res)
    expect(err?.code).toBe('validation')
    expect(err?.fields).toHaveProperty('id.0', expect.stringContaining('null'))
  })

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
          async handler(input) {
            received.push(input)
            return input
          },
        },
      ],
    })
    pluginRegistry.enableForWorkspace(testFixture.workspace.id, pluginId)

    const explicitValues = { requiredString: 'set', nullableValue: null, stringValue: null, extra: null }
    const accepted = await rpc(testFixture.workspace.id, headers, {
      name: toolName,
      arguments: explicitValues,
    })
    expect(toolError(accepted)).toBeUndefined()
    expect(received).toStrictEqual([explicitValues])

    const rejected = await rpc(testFixture.workspace.id, headers, {
      name: toolName,
      arguments: { requiredString: null },
    })
    expect(toolError(rejected)?.code).toBe('validation')
    expect(received).toHaveLength(1)
  })

  test('keeps group and project clear values flowing through MCP', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const project = await seedProject(testFixture.workspace.id)
    const { groupId } = await seedGroupGrant(testFixture.workspace.id, testFixture.user.id, project.id)

    const setDescription = await rpc(testFixture.workspace.id, headers, {
      name: 'update_group',
      arguments: { description: 'temporary description', id: groupId },
    })
    expect(toolError(setDescription)).toBeUndefined()
    const clearDescription = await rpc(testFixture.workspace.id, headers, {
      name: 'update_group',
      arguments: { description: null, id: groupId },
    })
    expect(toolError(clearDescription)).toBeUndefined()
    const group = await env.DB.prepare('SELECT description FROM user_groups WHERE id = ?')
      .bind(groupId)
      .first<{ description: string | null }>()
    expect(group?.description).toBeNull()

    const projectSet = await rpc(testFixture.workspace.id, headers, {
      name: 'update_project',
      arguments: { agentWipLimit: 5, id: project.id },
    })
    expect(toolError(projectSet)).toBeUndefined()
    const projectClear = await rpc(testFixture.workspace.id, headers, {
      name: 'update_project',
      arguments: { agentWipLimit: null, id: project.id },
    })
    expect(toolError(projectClear)).toBeUndefined()
    const projectRow = await env.DB.prepare('SELECT agent_wip_limit FROM projects WHERE id = ?')
      .bind(project.id)
      .first<{ agent_wip_limit: number | null }>()
    expect(projectRow?.agent_wip_limit).toBeNull()
  })

  test('accepts nullable create_issue fields declared by the MCP schema', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const project = await seedProject(testFixture.workspace.id)
    const res = await rpc(testFixture.workspace.id, headers, {
      name: 'create_issue',
      arguments: {
        projectId: project.id,
        title: 'Nullable create inputs',
        statusId: null,
        parentId: null,
        typeId: null,
      },
    })
    expect(toolError(res)).toBeUndefined()
  })

  test('treats optional query nullish values at the MCP tool boundary', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)

    const issueList = await rpc(testFixture.workspace.id, headers, {
      name: 'list_issues',
      arguments: { bodyChars: null },
    })
    expect(toolError(issueList)).toBeUndefined()

    const wikiSearch = await rpc(testFixture.workspace.id, headers, {
      name: 'search_wiki',
      arguments: { cursor: null, query: 'no matching test page' },
    })
    expect(toolError(wikiSearch)).toBeUndefined()

    const wikiChanges = await rpc(testFixture.workspace.id, headers, {
      name: 'list_wiki_changes',
      arguments: { since: null },
    })
    expect(toolError(wikiChanges)?.code).toBe('validation')
  })

  test('still reports missing required arguments by name (PROJ-877)', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const res = await rpc(testFixture.workspace.id, headers, {
      name: 'create_issue',
      arguments: {},
    })
    const err = toolError(res)
    expect(err?.code).toBe('validation')
    expect(err?.message).toContain('Missing required argument(s)')
    expect(err?.fields).toBeDefined()
    expect(err?.fields).toHaveProperty('title')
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
        assigneeId: null,
        labels: ['a'],
        limit: 3,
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
      validateToolArgs(schema, { status: 'done', assigneeId: null, labels: null, title: null, limit: '3' }),
    ).toStrictEqual([])
    expect(validateToolArgs({ properties: { flag: { type: 'boolean' } } }, { flag: 'true' })).toStrictEqual([])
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
    expect(validateToolArgs(requiredNullable, { value: null })).toStrictEqual([])
    expect(validateToolArgs(requiredNullable, {})).toStrictEqual([{ path: 'value', message: 'is required' }])
  })

  test('validates optional numeric limits only when supplied', () => {
    expect(validateToolArgs(schema, { status: 'todo', limit: 'ten' }).map((issue) => issue.path)).toStrictEqual([
      'limit',
    ])
    expect(validateToolArgs(schema, { status: 'todo' })).toStrictEqual([])
  })
})
