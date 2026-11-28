import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { toolError } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { parseNativeMcpText, readNativeJson } from '#api/test/response-json.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { seedTestData, mcpCall, callMcpTool, IssuePageResponse } from './endpoint-fixture.ts'

describe('covers MCP endpoint', () => {
  test('covers MCP list_issues returns { items, next } (PROJ-891); REST keeps { items, nextCursor }', async () => {
    const { headers, workspaceId } = await seedTestData()
    const mcpRes = await callMcpTool(workspaceId, { arguments: {}, name: 'list_issues' }, headers)
    const mcpData = parseNativeMcpText(mcpRes.result.content[0].text, IssuePageResponse)

    const restRes = await fetchNativeApi('http://localhost/api/issues', { headers })
    const restData = await readNativeJson(restRes, IssuePageResponse)

    expect(Array.isArray(mcpData.items)).toBe(true)
    expect('nextCursor' in mcpData).toBe(false)
    expect(Array.isArray(restData.items)).toBe(true)
    expect('nextCursor' in restData).toBe(true)
  })

  test('covers MCP get_issue by ref returns issue', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    // Create via MCP; project key is 'PROJ', first issue = PROJ-1
    await mcpCall(workspaceId, { name: 'create_issue', arguments: { projectId, title: 'Ref via MCP' } }, headers)

    const res = await callMcpTool(workspaceId, { arguments: { ref: 'PROJ-1' }, name: 'get_issue' }, headers)
    const issue = parseNativeMcpText(res.result.content[0].text, Schema.Struct({ title: Schema.String }))
    expect(issue.title).toBe('Ref via MCP')
  })

  test('covers MCP get_issue for unknown id returns error', async () => {
    const { headers, workspaceId } = await seedTestData()
    const res = await mcpCall(
      workspaceId,
      { name: 'get_issue', arguments: { id: await runTestEffect(fixtureUuid) } },
      headers,
    )
    const err = toolError(res)
    expect(err?.code).toBe('not_found')
    expect(err?.message).toMatch(/not found/iu)
  })
})
