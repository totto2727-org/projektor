import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedFixture, seedMember, seedUser, toolError } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { parseNativeMcpText, IdResponse, readNativeJson, readNativeMcpResultText } from '#api/test/response-json.ts'

import { seedOwnerMcpFixture } from './scenario-fixture.ts'

describe('issues — assignee workspace membership (PROJ-785)', () => {
  test('covers MCP create_issue accepts a real workspace member as assignee', async () => {
    const { mcpCall, projectId, workspaceId } = await seedOwnerMcpFixture()
    const assignee = await seedUser('proj785-mcp-member@example.com')
    await seedMember(workspaceId, assignee.id)
    const res = await mcpCall({
      arguments: { assigneeId: assignee.id, projectId, title: 'Good assignee via MCP' },
      name: 'create_issue',
    })
    expect(res.error).toBeUndefined()
  })

  test('covers MCP update_issue rejects reassigning to a user from another workspace', async () => {
    const { mcpCall, projectId } = await seedOwnerMcpFixture()
    const otherFixture = await seedFixture()
    const createResp = await mcpCall({
      arguments: { projectId, title: 'To reassign via MCP' },
      name: 'create_issue',
    })
    const { id } = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    const res = await mcpCall({ arguments: { assigneeId: otherFixture.user.id, id }, name: 'update_issue' })
    expect(res.error).toBeUndefined()
    expect(toolError(res)?.code).toBe('validation')
    expect(toolError(res)?.fields?.assigneeId).toBeDefined()
  })

  test('covers MCP update_issue null clears the assignee without a membership check', async () => {
    const { mcpCall, projectId, slug, token, workspaceId } = await seedOwnerMcpFixture()
    const assignee = await seedUser('proj785-mcp-clear@example.com')
    await seedMember(workspaceId, assignee.id)
    const createResp = await mcpCall({
      arguments: { assigneeId: assignee.id, projectId, title: 'Will be cleared via MCP' },
      name: 'create_issue',
    })
    const { id } = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    const res = await mcpCall({
      // oxlint-disable-next-line unicorn/no-null -- An explicit MCP clear bypasses assignee membership validation.
      arguments: { assigneeId: null, id },
      name: 'update_issue',
    })
    expect(res.error).toBeUndefined()

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(
      getRes,
      Schema.Struct({ assignee_id: Schema.Union([Schema.String, Schema.Null]) }),
    )
    expect(issue.assignee_id).toBeNull()
  })
})
