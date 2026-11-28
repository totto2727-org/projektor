import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedTaskType, toolError } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { parseNativeMcpText, IdResponse, readNativeJson, readNativeMcpResultText } from '#api/test/response-json.ts'

import { seedOwnerMcpFixture } from './scenario-fixture.ts'

describe('issues MCP — typeId', () => {
  /*
   * PROJ-571: changing an epic's type away from Epic while it still has children
   * silently orphans them from the epic UI/rollups — block it at the service layer
   * so both REST and MCP callers get the guard.
   */
  test('covers MCP update_issue rejects demoting an epic that still has children', async () => {
    const { mcpCall, projectId, slug, token, workspaceId } = await seedOwnerMcpFixture()
    const { id: epicTypeId } = await seedTaskType(workspaceId, { key: 'epic', name: 'Epic' })
    const { id: storyTypeId } = await seedTaskType(workspaceId, { key: 'story', name: 'Story' })

    const createResp = await mcpCall({
      arguments: { projectId, title: 'Parent epic', typeId: epicTypeId },
      name: 'create_issue',
    })
    const { id: epicId } = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    await mcpCall({
      arguments: { parentId: epicId, projectId, title: 'Child of epic' },
      name: 'create_issue',
    })

    const updateResp = await mcpCall({
      arguments: { id: epicId, typeId: storyTypeId },
      name: 'update_issue',
    })
    expect(updateResp.error).toBeUndefined()
    expect(toolError(updateResp)?.code).toBe('validation')
    expect(toolError(updateResp)?.message).toContain('child issues')

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${epicId}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ type_id: Schema.String }))
    expect(issue.type_id).toBe(epicTypeId)
  })

  test('covers MCP update_issue allows retyping a non-epic parent that still has children', async () => {
    const { mcpCall, projectId, slug, token, workspaceId } = await seedOwnerMcpFixture()
    const { id: storyTypeId } = await seedTaskType(workspaceId, { key: 'story', name: 'Story' })
    const { id: bugTypeId } = await seedTaskType(workspaceId, { key: 'bug', name: 'Bug' })

    const createResp = await mcpCall({
      arguments: { projectId, title: 'Story parent', typeId: storyTypeId },
      name: 'create_issue',
    })
    const { id: parentId } = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    await mcpCall({
      arguments: { parentId, projectId, title: 'Child of story' },
      name: 'create_issue',
    })

    const updateResp = await mcpCall({
      arguments: { id: parentId, typeId: bugTypeId },
      name: 'update_issue',
    })
    expect(updateResp.error).toBeUndefined()

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${parentId}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ type_id: Schema.String }))
    expect(issue.type_id).toBe(bugTypeId)
  })

  test("covers MCP update_issue allows changing an epic's type once it has no children", async () => {
    const { mcpCall, projectId, slug, token, workspaceId } = await seedOwnerMcpFixture()
    const { id: epicTypeId } = await seedTaskType(workspaceId, { key: 'epic', name: 'Epic' })
    const { id: storyTypeId } = await seedTaskType(workspaceId, { key: 'story', name: 'Story' })

    const createResp = await mcpCall({
      arguments: { projectId, title: 'Childless epic', typeId: epicTypeId },
      name: 'create_issue',
    })
    const { id: epicId } = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    const updateResp = await mcpCall({
      arguments: { id: epicId, typeId: storyTypeId },
      name: 'update_issue',
    })
    expect(updateResp.error).toBeUndefined()

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${epicId}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ type_id: Schema.String }))
    expect(issue.type_id).toBe(storyTypeId)
  })
})
