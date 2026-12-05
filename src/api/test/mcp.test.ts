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
  test('initialize returns server info', async () => {
    const { headers, workspaceId } = await seedTestData()
    const response = await mcpFetch({ workspaceId, headers }, { method: 'initialize', params: {} })
    const serverInfo = Schema.Struct({ name: Schema.String, version: Schema.String })
    const initializeResult = Schema.Struct({ protocolVersion: Schema.String, serverInfo, instructions: Schema.String })
    const res = await readNativeJson(response, Schema.Struct({ result: initializeResult }))
    /*
     * "2025-11-25" is the latest *legacy* protocol version (initialize handshake).
     * "2026-07-28" denotes the modern per-request `_meta` era, which has no
     * initialize method — claiming it here while still running the legacy
     * handshake would misrepresent what this server actually implements.
     */
    expect(res.result.protocolVersion).toBe('2025-11-25')

    /*
     * __PROJEKTOR_VERSION__ is only injected by the release build (scripts/build-release.sh);
     * tests run without that define, so the fallback applies.
     */
    expect(res.result.serverInfo).toMatchObject({ name: 'projektor', version: 'dev' })
    // Instructions point at the canonical workflow spec rather than restating rules (PROJ-251).
    expect(res.result.instructions).toContain('get_workflow')
    // PROJ-599: instructions point working-an-epic agents at the shipped playbook.
    expect(res.result.instructions).toContain('get_playbook("epic-goal")')
    // PROJ-600: capabilities advertise the native prompts primitive.
    expect(res.result).toHaveProperty('capabilities.prompts')
  })

  test('initialize response carries no session identifier (PROJ-452)', async () => {
    const { headers, workspaceId } = await seedTestData()
    const res = await mcpFetch({ workspaceId, headers }, { method: 'initialize', params: {} })
    expect(res.headers.get('Mcp-Session-Id')).toBeNull()
    const body = await readNativeJson(res, Schema.Struct({ result: JsonRecordResponse }))
    expect(body.result).not.toHaveProperty('sessionId')
  })

  test('calls tools/list directly with no prior initialize and no session header (PROJ-452)', async () => {
    const { headers, workspaceId } = await seedTestData()
    /*
     * The 2026-07-28 spec drops the initialize/initialized handshake and
     * Mcp-Session-Id requirement; this asserts projektor never depended on
     * either in the first place — a fresh request with no session state
     * attached succeeds identically to one preceded by `initialize`.
     */
    const resResponse = await mcpFetch({ workspaceId, headers }, { method: 'tools/list', params: {} })
    const res = await readNativeJson(resResponse, listResult)
    expect(res.result.tools.length).toBeGreaterThan(0)
  })

  test('tools/list includes cache hints (PROJ-454)', async () => {
    const { headers, workspaceId } = await seedTestData()
    const resResponse = await mcpFetch({ workspaceId, headers }, { method: 'tools/list', params: {} })
    const res = await readNativeJson(resResponse, cacheResult)
    expect(res.result.ttlMs).toBeGreaterThan(0)
    expect(res.result.cacheScope).toBe('private')
  })
})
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
