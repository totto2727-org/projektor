import { Schema } from 'effect'
import { assert, beforeEach, describe, expect, test } from 'vite-plus/test'

import { batchLoadCustomFields } from '#commands/custom-fields.ts'
import { runIndexedInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import {
  authHeaders,
  seedCustomFieldDef,
  seedCustomFieldValue,
  seedFixture,
  seedGroupGrant,
  seedIssue,
  seedProject,
} from './helpers.ts'
import { stringifyOrderedFields, fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import {
  KeyListResponse,
  OkResponse,
  parseNativeMcpText,
  IdResponse,
  JsonListResponse,
  readNativeJson,
  readNativeMcpResultText,
} from './response-json.ts'

const toolList = Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) })

// ─── MCP parity ──────────────────────────────────────────────────────────────

interface McpParityCredentials {
  slug: string
  token: string
  workspaceId: string
}

interface McpParityTestContext {
  requestAuth: McpParityCredentials
}

const mcpCall = async function mcpCall(
  { slug, token, workspaceId }: McpParityCredentials,
  method: string,
  params: unknown,
): Promise<{ result?: { content: { text: string }[] }; error?: { message: string } }> {
  const res = await fetchNativeApi(
    `http://localhost/mcp/${workspaceId}`,
    requestOptionsWithBody(
      'POST',
      { ...authHeaders(token, slug), 'Content-Type': 'application/json' },
      stringifyOrderedFields([
        ['jsonrpc', '2.0'],
        ['id', 1],
        ['method', method],
        ['params', params],
      ]),
    ),
  )
  return res.json()
}

describe('custom Fields — MCP parity', () => {
  beforeEach<McpParityTestContext>(async (context) => {
    const { token, workspace } = await seedFixture({ role: 'owner' })
    context.requestAuth = { slug: workspace.slug, token, workspaceId: workspace.id }
  })

  test<McpParityTestContext>('list_custom_field_defs returns empty list', async ({ requestAuth }) => {
    const resp = await mcpCall(requestAuth, 'tools/call', { arguments: {}, name: 'list_custom_field_defs' })
    expect(resp.error).toBeUndefined()
    const data = parseNativeMcpText(readNativeMcpResultText(resp.result), JsonListResponse)
    expect(Array.isArray(data)).toBe(true)
    expect(data).toHaveLength(0)
  })

  test<McpParityTestContext>('create_custom_field_def then list returns it', async ({ requestAuth }) => {
    await mcpCall(requestAuth, 'tools/call', {
      arguments: { key: 'effort', label: 'Effort', type: 'number' },
      name: 'create_custom_field_def',
    })
    const resp = await mcpCall(requestAuth, 'tools/call', { arguments: {}, name: 'list_custom_field_defs' })
    const data = parseNativeMcpText(readNativeMcpResultText(resp.result), KeyListResponse)
    expect(data).toHaveLength(1)
    expect(data[0].key).toBe('effort')
  })

  test<McpParityTestContext>('delete_custom_field_def via MCP returns ok', async ({ requestAuth }) => {
    const createResp = await mcpCall(requestAuth, 'tools/call', {
      arguments: { key: 'tmp', label: 'Tmp', type: 'text' },
      name: 'create_custom_field_def',
    })
    const created = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    const deleteResp = await mcpCall(requestAuth, 'tools/call', {
      name: 'delete_custom_field_def',
      arguments: { id: created.id },
    })
    const deleted = parseNativeMcpText(readNativeMcpResultText(deleteResp.result), OkResponse)
    expect(deleted.ok).toBe(true)
  })

  test<McpParityTestContext>('list_custom_field_defs appears in tools/list', async ({ requestAuth }) => {
    const resp = await mcpCall(requestAuth, 'tools/list', {})
    const result: unknown = resp.result
    assert(Schema.is(toolList)(result))
    const { tools } = result
    const names = tools.map((tool) => tool.name)
    expect(names).toContain('list_custom_field_defs')
    expect(names).toContain('create_custom_field_def')
    expect(names).toContain('update_custom_field_def')
    expect(names).toContain('delete_custom_field_def')
  })
})

// ─── PROJ-197: batchLoadCustomFields workspace scoping ─────────────────────────

describe('covers PROJ-197: batchLoadCustomFields is workspace-scoped', () => {
  test('never returns custom field values from another workspace, even for foreign issue IDs', async () => {
    const wsA = await seedFixture({ role: 'owner' })
    const wsB = await seedFixture({ role: 'owner' })
    const projA = await seedProject(wsA.workspace.id, 'AAA')
    const projB = await seedProject(wsB.workspace.id, 'BBB')

    const issueA = await seedIssue(wsA.workspace.id, projA.id, wsA.user.id)
    const issueB = await seedIssue(wsB.workspace.id, projB.id, wsB.user.id)

    const defA = await seedCustomFieldDef(wsA.workspace.id, { key: 'sev', label: 'Severity' })
    const defB = await seedCustomFieldDef(wsB.workspace.id, { key: 'sev', label: 'Severity' })
    await seedCustomFieldValue(issueA.id, defA.id, 'high-A')
    await seedCustomFieldValue(issueB.id, defB.id, 'high-B')

    // Pass BOTH issue IDs but scope to workspace A — only A's value may come back.
    const loaded = await batchLoadCustomFields(env.DB, wsA.workspace.id, [issueA.id, issueB.id])

    expect(loaded[issueA.id]).toHaveLength(1)
    expect(loaded[issueA.id][0].value).toBe('high-A')
    // The foreign workspace's issue must be absent entirely — no cross-tenant leak.
    expect(loaded[issueB.id]).toBeUndefined()
  })

  /*
   * Regression: a full 100-issue page bound 100 ids + 1 workspaceId = 101 params,
   * exceeding D1's 100-bound-parameter cap → the query threw and listIssues 500'd
   * (invisible in CI because SQLite allows 32766 params). batchLoadCustomFields now
   * chunks the ids; this proves results still merge correctly across chunk boundaries.
   */
  // Seeds 95 issues sequentially; coverage instrumentation pushes this past the 5s default
  test('loads values for more issues than the chunk size (spans multiple D1 queries)', async () => {
    const ws = await seedFixture({ role: 'owner' })
    const proj = await seedProject(ws.workspace.id, 'CHK')
    const def = await seedCustomFieldDef(ws.workspace.id, { key: 'sp', label: 'Story Points' })

    // > CHUNK_SIZE (90), so ids span two queries
    const COUNT = 95
    const issueIds: string[] = []
    await runIndexedInOrder(COUNT, async (index): Promise<void> => {
      const issue = await seedIssue(ws.workspace.id, proj.id, ws.user.id)
      await seedCustomFieldValue(issue.id, def.id, String(index))
      issueIds.push(issue.id)
    })

    const loaded = await batchLoadCustomFields(env.DB, ws.workspace.id, issueIds)

    expect(Object.keys(loaded)).toHaveLength(COUNT)
    expect(issueIds.map((id) => loaded[id].map((field) => field.value))).toStrictEqual(
      Array.from({ length: COUNT }, (_value, index) => [String(index)]),
    )
  }, 15_000)
})

describe('covers PROJ-837: custom field definitions respect project access', () => {
  test('a member only sees definitions for projects they are granted (plus workspace-level ones)', async () => {
    const { workspace, user, token } = await seedFixture({ role: 'member' })
    const granted = await seedProject(workspace.id, 'OPEN')
    const restricted = await seedProject(workspace.id, 'SECRET')
    await seedGroupGrant(workspace.id, user.id, granted.id, 'member')
    await seedCustomFieldDef(workspace.id, { key: 'ws_field' })
    await seedCustomFieldDef(workspace.id, { key: 'open_field', projectId: granted.id })
    await seedCustomFieldDef(workspace.id, { key: 'secret_field', projectId: restricted.id })

    const all = await fetchNativeApi('http://localhost/api/custom-fields', {
      headers: authHeaders(token, workspace.slug),
    })
    expect(all.status).toBe(200)
    const definitions = await readNativeJson(all, KeyListResponse)
    const keys = definitions.map((definition) => definition.key).toSorted()
    expect(keys).toStrictEqual(['open_field', 'ws_field'])

    const scoped = await fetchNativeApi(`http://localhost/api/custom-fields?projectId=${restricted.id}`, {
      headers: authHeaders(token, workspace.slug),
    })
    const scopedDefinitions = await readNativeJson(scoped, KeyListResponse)
    const scopedKeys = scopedDefinitions.map((definition) => definition.key)
    expect(scopedKeys).toStrictEqual(['ws_field'])
  })
})
