import { String, Array, Iterable, Predicate } from 'effect'
import { afterAll, beforeAll, describe, expect, test } from 'vite-plus/test'

import { validateToolArgs } from '#api/mcp/validate-args.ts'
import { pluginRegistry } from '#api/plugins/registry.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture, seedProject, seedGroupGrant, toolError } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'

/*
 * PROJ-920: MCP arguments are validated against each tool's inputSchema (types, enums,
 * lengths, required) before the handler runs, so a wrongly-typed argument is a validation
 * tool error naming the field — never a handler crash surfacing as an internal error.
 */

type Schema = Record<string, unknown>

const schemaType = function schemaType(schema: Schema): string | undefined {
  return globalThis.Array.isArray(schema.type) ? (schema.type[0] as string) : (schema.type as string | undefined)
}

const validValue = function validValue(schema: Schema): unknown {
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

const wrongValue = function wrongValue(schema: Schema): unknown {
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

const rpc = async function rpc(
  workspaceId: string,
  headers: Record<string, string>,
  method: string,
  params: unknown,
): Promise<{ result?: { tools: { name: string; inputSchema: Schema }[] } }> {
  const res = await fetchNativeApi(
    `http://localhost/mcp/${workspaceId}`,
    requestOptionsWithBody('POST', headers, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })),
  )
  return res.json()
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
    const list = await rpc(testFixture.workspace.id, headers, 'tools/list', {})
    const tools = list.result?.tools ?? []
    expect(tools.length).toBeGreaterThan(50)

    const failures: string[] = []
    let checked = 0
    await runInOrder(tools, async (tool): Promise<void> => {
      const props = (tool.inputSchema.properties ?? {}) as Record<string, Schema>
      const required = ((tool.inputSchema.required ?? []) as string[]).filter((key) => Object.hasOwn(props, key))
      const target = required.find((key) => Predicate.isNotNullish(wrongValue(props[key])))
      if (Predicate.isNotNullish(target) && String.isNonEmpty(target)) {
        const args: Record<string, unknown> = {}
        Iterable.forEach(required, (key) => {
          args[key] = validValue(props[key])
        })
        args[target] = wrongValue(props[target])

        const res = await rpc(testFixture.workspace.id, headers, 'tools/call', {
          name: tool.name,
          arguments: args,
        })
        checked += 1
        const err = toolError(res)
        if (err?.code !== 'validation' || !err.fields || !(target in err.fields)) {
          failures.push(`${tool.name}.${target}: ${err?.code ?? 'ok'} ${err?.message ?? ''}`)
        }
      }
    })
    expect(checked).toBeGreaterThan(50)
    expect(failures).toStrictEqual([])
  })

  test('puts the failing field in fields like a service ValidationError', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const res = await rpc(testFixture.workspace.id, headers, 'tools/call', {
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
    const res = await rpc(testFixture.workspace.id, headers, 'tools/call', {
      name: 'get_issue',
      arguments: { id: null },
    })
    const err = toolError(res)
    expect(err?.code).toBe('validation')
    expect(err?.fields?.id?.[0]).toContain('null')
  })

  test('passes undeclared explicit null through plugin tools while validating declared nullability', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const pluginId = `null-argument-${crypto.randomUUID()}`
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

    const accepted = await rpc(testFixture.workspace.id, headers, 'tools/call', {
      name: toolName,
      arguments: { requiredString: 'set', nullableValue: null, stringValue: null, extra: null },
    })
    expect(toolError(accepted)).toBeUndefined()
    expect(received).toStrictEqual([{ requiredString: 'set', nullableValue: null, stringValue: null, extra: null }])

    const rejected = await rpc(testFixture.workspace.id, headers, 'tools/call', {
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

    const setDescription = await rpc(testFixture.workspace.id, headers, 'tools/call', {
      name: 'update_group',
      arguments: { description: 'temporary description', id: groupId },
    })
    expect(toolError(setDescription)).toBeUndefined()
    const clearDescription = await rpc(testFixture.workspace.id, headers, 'tools/call', {
      name: 'update_group',
      arguments: { description: null, id: groupId },
    })
    expect(toolError(clearDescription)).toBeUndefined()
    const group = await env.DB.prepare('SELECT description FROM user_groups WHERE id = ?')
      .bind(groupId)
      .first<{ description: string | null }>()
    expect(group?.description).toBeNull()

    const projectSet = await rpc(testFixture.workspace.id, headers, 'tools/call', {
      name: 'update_project',
      arguments: { agentWipLimit: 5, id: project.id },
    })
    expect(toolError(projectSet)).toBeUndefined()
    const projectClear = await rpc(testFixture.workspace.id, headers, 'tools/call', {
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
    const res = await rpc(testFixture.workspace.id, headers, 'tools/call', {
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

    const issueList = await rpc(testFixture.workspace.id, headers, 'tools/call', {
      name: 'list_issues',
      arguments: { bodyChars: null },
    })
    expect(toolError(issueList)).toBeUndefined()

    const wikiSearch = await rpc(testFixture.workspace.id, headers, 'tools/call', {
      name: 'search_wiki',
      arguments: { cursor: null, query: 'no matching test page' },
    })
    expect(toolError(wikiSearch)).toBeUndefined()

    const wikiChanges = await rpc(testFixture.workspace.id, headers, 'tools/call', {
      name: 'list_wiki_changes',
      arguments: { since: null },
    })
    expect(toolError(wikiChanges)?.code).toBe('validation')
  })

  test('still reports missing required arguments by name (PROJ-877)', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const res = await rpc(testFixture.workspace.id, headers, 'tools/call', {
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
  const schema: Schema = {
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
    const requiredNullable: Schema = {
      type: 'object',
      properties: { value: { type: 'string', nullable: true } },
      required: ['value'],
    }
    expect(validateToolArgs(requiredNullable, { value: null })).toStrictEqual([])
    expect(validateToolArgs(requiredNullable, {})).toStrictEqual([{ path: 'value', message: 'is required' }])
    expect(validateToolArgs(schema, { status: 'todo', limit: 'ten' }).map((issue) => issue.path)).toStrictEqual([
      'limit',
    ])
    expect(validateToolArgs(schema, { status: 'todo' })).toStrictEqual([])
  })
})
