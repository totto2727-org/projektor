import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { seedMember, seedUser } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { parseNativeMcpText, IdResponse, readNativeJson } from '#api/test/response-json.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'

import { seedTestData, mcpCall, callMcpTool, IssuePageResponse } from './endpoint-fixture.ts'

describe('covers MCP endpoint', () => {
  // --- Issues: REST/MCP parity tests ---

  test('covers MCP create_issue with assigneeId and labels persists them', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const assignee = await seedUser('mcp-assignee@example.com')
    await seedMember(workspaceId, assignee.id)

    const createRes = await callMcpTool(
      workspaceId,
      {
        name: 'create_issue',
        arguments: {
          projectId,
          title: 'With assignee',
          assigneeId: assignee.id,
          labels: ['mcp', 'test'],
        },
      },
      headers,
    )
    const created = parseNativeMcpText(createRes.result.content[0].text, IdResponse)
    expect(isNonEmptyText(created.id)).toBe(true)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${created.id}`, { headers })
    const issue = await readNativeJson(getRes, Schema.Struct({ assignee_id: Schema.String, labels: Schema.String }))
    expect(issue.assignee_id).toBe(assignee.id)
    expect(JSON.parse(issue.labels)).toStrictEqual(['mcp', 'test'])
  })

  test('covers MCP update_issue with assigneeId and labels updates them', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const assignee = await seedUser('mcp-upd-assignee@example.com')
    await seedMember(workspaceId, assignee.id)

    const createRes = await callMcpTool(
      workspaceId,
      { name: 'create_issue', arguments: { projectId, title: 'Before update' } },
      headers,
    )
    const { id } = parseNativeMcpText(createRes.result.content[0].text, IdResponse)

    await mcpCall(
      workspaceId,
      { name: 'update_issue', arguments: { id, assigneeId: assignee.id, labels: ['updated'] } },
      headers,
    )

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, { headers })
    const issue = await readNativeJson(getRes, Schema.Struct({ assignee_id: Schema.String, labels: Schema.String }))
    expect(issue.assignee_id).toBe(assignee.id)
    expect(JSON.parse(issue.labels)).toStrictEqual(['updated'])
  })

  test('covers MCP list_issues with assignee filter returns same subset as REST', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const assignee = await seedUser('mcp-list-assignee@example.com')
    await seedMember(workspaceId, assignee.id)

    // Create two issues; only one assigned
    await mcpCall(workspaceId, { name: 'create_issue', arguments: { projectId, title: 'Unassigned' } }, headers)
    await mcpCall(
      workspaceId,
      { name: 'create_issue', arguments: { projectId, title: 'Assigned', assigneeId: assignee.id } },
      headers,
    )

    // MCP filter
    const mcpRes = await callMcpTool(
      workspaceId,
      { name: 'list_issues', arguments: { assignee: assignee.id } },
      headers,
    )
    const mcpData = parseNativeMcpText(mcpRes.result.content[0].text, IssuePageResponse)
    expect(mcpData.items).toHaveLength(1)
    expect(mcpData.items[0]).toHaveProperty('title', 'Assigned')

    // REST filter — same result
    const restRes = await fetchNativeApi(`http://localhost/api/issues?assignee=${assignee.id}`, {
      headers,
    })
    const restData = await readNativeJson(restRes, IssuePageResponse)
    expect(restData.items).toHaveLength(1)
    expect(restData.items[0]).toHaveProperty('title', 'Assigned')
  })
})
