import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedTaskType, toolError, seedProjectFixture } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson, parseNativeMcpText, readNativeMcpResultText } from '#api/test/response-json.ts'

import { seedScenarioFixture, seedOwnerMcpFixture } from './scenario-fixture.ts'

describe('issues API', () => {
  test('handles PATCH sets parentId on an existing issue', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const parentRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Parent' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: parentId } = await readNativeJson(parentRes, IdResponse)

    const childRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Child (no parent yet)' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: childId } = await readNativeJson(childRes, IdResponse)

    const patchRes = await fetchNativeApi(`http://localhost/api/issues/${childId}`, {
      body: JSON.stringify({ parentId }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })
    expect(patchRes.status).toBe(200)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${childId}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ parent_id: Schema.String }))
    expect(issue.parent_id).toBe(parentId)
  })

  test('handles PATCH clears parentId by setting it to null', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const parentRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Parent to detach from' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: parentId } = await readNativeJson(parentRes, IdResponse)

    const childRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ parentId, projectId, title: 'Child' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: childId } = await readNativeJson(childRes, IdResponse)

    await fetchNativeApi(`http://localhost/api/issues/${childId}`, {
      // oxlint-disable-next-line unicorn/no-null -- PATCH must explicitly clear the stored parent link.
      body: JSON.stringify({ parentId: null }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${childId}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ parent_id: Schema.Union([Schema.String, Schema.Null]) }))
    expect(issue.parent_id).toBeNull()
  })

  test('handles POST rejects self as parent', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    // Create issue first, then try to set itself as parent via PATCH
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Self-ref' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id } = await readNativeJson(createRes, IdResponse)

    const patchRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      body: JSON.stringify({ parentId: id }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })
    expect(patchRes.status).toBe(400)
  })
})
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
describe('issues KV cache', () => {
  test('updateIssue invalidates the cache so next getIssue re-fetches from D1', async () => {
    const { projectId, slug, token } = await seedProjectFixture()
    const createRes = await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        {
          Authorization: `Bearer ${token}`,
          'X-Workspace-Slug': slug,
          'Content-Type': 'application/json',
        },
        JSON.stringify({ projectId, title: 'Before update' }),
      ),
    )
    const { id } = await readNativeJson(createRes, IdResponse)

    // Warm the cache
    await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Workspace-Slug': slug,
        'Content-Type': 'application/json',
      },
    })

    // PATCH should invalidate the cache
    await fetchNativeApi(
      `http://localhost/api/issues/${id}`,
      requestOptionsWithBody(
        'PATCH',
        {
          Authorization: `Bearer ${token}`,
          'X-Workspace-Slug': slug,
          'Content-Type': 'application/json',
        },
        JSON.stringify({ title: 'After update' }),
      ),
    )

    // Next GET must reflect the new value (fetched from D1, not stale cache)
    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Workspace-Slug': slug,
        'Content-Type': 'application/json',
      },
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ title: Schema.String }))
    expect(issue.title).toBe('After update')
  })
})
