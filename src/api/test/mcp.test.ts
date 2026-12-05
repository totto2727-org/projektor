import { Schema } from 'effect'
import { describe, expect, test, beforeAll } from 'vite-plus/test'

import { pluginRegistry } from '#api/plugins/registry.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { authHeaders, seedFixture, toolError, seedIssue, seedProjectFixture } from './helpers.ts'
import { readFixtureProjectKey, callIssueFixtureMcpTool } from './issues/scenario-fixture.ts'
import { raiseCatalogRateLimit, rpc } from './mcp/arg-validation-scenario-fixture.ts'
import { seedTestData, mcpFetch, listResult } from './mcp/endpoint-fixture.ts'
import { fetchNativeApi } from './native-fetch.ts'
import {
  JsonRecordResponse,
  readNativeJson,
  parseNativeMcpText,
  IdListResponse,
  TitleListResponse,
  readNativeMcpResultText,
} from './response-json.ts'

const cacheResult = Schema.Struct({ result: Schema.Struct({ ttlMs: Schema.Number, cacheScope: Schema.String }) })
describe('covers MCP endpoint', () => {
  test('server/discover advertises Effect MCP 2026-07-28 tools and prompts without a session', async () => {
    const { headers, workspaceId } = await seedTestData()
    const response = await mcpFetch({ workspaceId, headers }, { method: 'server/discover', params: {} })
    const discover = Schema.Struct({
      supportedVersions: Schema.Array(Schema.String),
      instructions: Schema.String,
      capabilities: JsonRecordResponse,
    })
    const { result } = await readNativeJson(response, Schema.Struct({ result: discover }))
    expect(response.headers.get('Mcp-Session-Id')).toBeNull()
    expect(result.supportedVersions).toStrictEqual(['2026-07-28'])
    expect(result.instructions).toContain('get_workflow')
    expect(result.instructions).toContain('epic-goal')
    expect(Object.keys(result.capabilities)).toStrictEqual(expect.arrayContaining(['tools', 'prompts']))
  })

  test('a fresh tools/list request does not need discovery or a session', async () => {
    const { headers, workspaceId } = await seedTestData()
    const response = await mcpFetch({ workspaceId, headers }, { method: 'tools/list', params: {} })
    const { result } = await readNativeJson(response, listResult)
    expect(result.tools.length).toBeGreaterThan(0)
  })

  test('tools/list includes cache hints (PROJ-454)', async () => {
    const { headers, workspaceId } = await seedTestData()
    const resResponse = await mcpFetch({ workspaceId, headers }, { method: 'tools/list', params: {} })
    const res = await readNativeJson(resResponse, cacheResult)
    expect(res.result.ttlMs).toBeGreaterThan(0)
    expect(res.result.cacheScope).toBe('private')
  })
})
type McpPluginFixture = Readonly<{
  request: Readonly<{ workspaceId: string; headers: Record<string, string> }>
  received: unknown[]
  toolName: string
}>

const seedMcpPlugin = async (): Promise<McpPluginFixture> => {
  const testFixture = await seedFixture({ role: 'owner' })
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

  return {
    request: {
      workspaceId: testFixture.workspace.id,
      headers: authHeaders(testFixture.token, testFixture.workspace.slug),
    },
    received,
    toolName,
  }
}

describe('covers PROJ-920: MCP tool arguments are type-checked before the handler runs', () => {
  beforeAll(raiseCatalogRateLimit)

  test('passes undeclared explicit null through plugin tools while validating declared nullability', async () => {
    const { request, received, toolName } = await seedMcpPlugin()
    // oxlint-disable-next-line unicorn/no-null -- The plugin must receive declared nullable, optional and undeclared keys with explicit JSON null values.
    const explicitValues = { requiredString: 'set', nullableValue: null, stringValue: null, extra: null }
    const accepted = await rpc(request.workspaceId, request.headers, {
      name: toolName,
      arguments: explicitValues,
    })
    expect(toolError(accepted)).toBeUndefined()
    expect(received).toStrictEqual([explicitValues])

    const rejected = await rpc(request.workspaceId, request.headers, {
      name: toolName,
      // oxlint-disable-next-line unicorn/no-null -- A required nonnullable string must reject explicit JSON null before invoking the plugin.
      arguments: { requiredString: null },
    })
    expect(toolError(rejected)?.code).toBe('validation')
    expect(received).toHaveLength(1)
  })

  test('workspace-specific tools are isolated across concurrent requests and direct calls', async () => {
    const { request, received, toolName } = await seedMcpPlugin()
    const otherWorkspace = await seedFixture({ role: 'owner' })
    const other = {
      workspaceId: otherWorkspace.workspace.id,
      headers: authHeaders(otherWorkspace.token, otherWorkspace.workspace.slug),
    }
    const list = { method: 'tools/list', params: {} }
    const [allowed, excluded] = await Promise.all([mcpFetch(request, list), mcpFetch(other, list)])
    const [allowedCatalog, excludedCatalog] = await Promise.all([
      readNativeJson(allowed, listResult),
      readNativeJson(excluded, listResult),
    ])
    expect(allowedCatalog.result.tools.map(({ name }) => name)).toContain(toolName)
    expect(excludedCatalog.result.tools.map(({ name }) => name)).not.toContain(toolName)
    const direct = await rpc(other.workspaceId, other.headers, {
      name: toolName,
      arguments: { requiredString: 'outsider' },
    })
    expect(direct).toMatchObject({ error: { code: -32_602 } })
    expect(received).toStrictEqual([])
  })
})
describe('covers PROJ-931 — compact MCP responses', () => {
  test('verbose/fields wrong types are rejected with a validation tool error before reaching the service', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const { id } = await seedIssue(workspaceId, projectId, userId, { title: 'Bad opts' })
    const badVerbose = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { id, verbose: 'yes' },
      name: 'get_issue',
    })
    expect(toolError(badVerbose)?.code).toBe('validation')

    const badFields = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { fields: 'nope', id },
      name: 'get_issue',
    })
    expect(toolError(badFields)?.code).toBe('validation')

    const badFieldsList = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { fields: [1, 2] },
      name: 'list_issues',
    })
    expect(toolError(badFieldsList)?.code).toBe('validation')
  })

  test('covers REST GET /api/issues/batch has parity with the MCP get_issues tool', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedProjectFixture({
      role: 'owner',
    })
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'REST Batch A' })
    const currentIssue = await seedIssue(workspaceId, projectId, userId, { title: 'REST Batch B' })
    const res = await fetchNativeApi(`http://localhost/api/issues/batch?ids=${issue.id},${currentIssue.id}`, {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(200)
    const dataShape = Schema.Struct({
      items: TitleListResponse,
    })
    const data = await readNativeJson(res, dataShape)
    expect(data.items.map((item) => item.title).toSorted()).toStrictEqual(['REST Batch A', 'REST Batch B'])
  })

  test('covers PROJ-931: get_issue MCP bytes drop by at least 40% vs the full pretty shape', async ({ annotate }) => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, slug, token, userId, workspaceId } = issueMcpFixture
    /*
     * A "typical" seeded issue per the ticket: no assignee, no custom fields, no
     * children/parent, no links — exactly the empty/default fields PROJ-931 targets.
     */
    const { id } = await seedIssue(workspaceId, projectId, userId, {
      priority: 'high',
      title: 'A typical seeded issue for byte measurement',
    })

    /*
     * "Before": the full shape, pretty-printed — what every MCP tool result looked like
     * pre-PROJ-931 (REST returns exactly this shape and formatting is reproduced here).
     */
    const restRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const fullIssue = await restRes.json()
    const beforeBytes = JSON.stringify(fullIssue, undefined, 2).length

    // "After": the actual MCP get_issue tool result (minified + compacted).
    const mcpRes = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { id }, name: 'get_issue' })
    const afterBytes = readNativeMcpResultText(mcpRes.result).length

    const reduction = (beforeBytes - afterBytes) / beforeBytes
    await annotate(`PROJ-931 get_issue bytes: before=${beforeBytes} after=${afterBytes}`)
    expect(reduction).toBeGreaterThanOrEqual(0.4)
    // Omission must pull its own weight, not hide behind minification alone.
    expect(afterBytes).toBeLessThan(JSON.stringify(fullIssue).length * 0.8)
  })

  test('get_issues resolves zero-padded refs like get_issue does', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Padded' })
    const padded = `${await readFixtureProjectKey(projectId)}-00${issue.number}`
    const res = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { refs: [padded] }, name: 'get_issues' })
    const data = parseNativeMcpText(
      readNativeMcpResultText(res.result),
      Schema.Struct({
        items: IdListResponse,
        missing: Schema.Array(Schema.String).pipe(Schema.mutable),
      }),
    )
    expect(data.items.map((item) => item.id)).toStrictEqual([issue.id])
    expect(data.missing).toStrictEqual([])
  })
})
