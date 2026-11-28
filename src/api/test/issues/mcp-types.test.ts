import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedTaskType } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { parseNativeMcpText, IdResponse, readNativeJson, readNativeMcpResultText } from '#api/test/response-json.ts'

import { seedOwnerMcpFixture } from './scenario-fixture.ts'

describe('issues MCP — typeId', () => {
  test('covers MCP create_issue with typeId persists the type', async () => {
    const { mcpCall, projectId, slug, token, workspaceId } = await seedOwnerMcpFixture()
    const { id: typeId } = await seedTaskType(workspaceId, { key: 'epic', name: 'Epic' })

    const createResp = await mcpCall({
      arguments: { projectId, title: 'Epic issue', typeId },
      name: 'create_issue',
    })
    expect(createResp.error).toBeUndefined()
    const { id } = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ type_id: Schema.String, type_key: Schema.String }))
    expect(issue.type_id).toBe(typeId)
    expect(issue.type_key).toBe('epic')
  })

  /*
   * Regression for PROJ-69: seeded default task types use 32-char hex hash IDs
   * (not dashed UUIDs). The typeId schema must accept them, or the seeded Epic
   * type can never be assigned to an issue.
   */
  test('covers MCP create_issue accepts a seeded-style 32-hex (non-UUID) typeId', async () => {
    const { mcpCall, projectId, slug, token, workspaceId } = await seedOwnerMcpFixture()
    const hashId = 'ea3df70345804c3d26ebf139816cae8f'
    const { id: typeId } = await seedTaskType(workspaceId, {
      id: hashId,
      key: 'epic',
      name: 'Epic',
    })
    expect(typeId).toBe(hashId)

    const createResp = await mcpCall({
      arguments: { projectId, title: 'Epic via hash id', typeId },
      name: 'create_issue',
    })
    expect(createResp.error).toBeUndefined()
    const { id } = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ type_id: Schema.String }))
    expect(issue.type_id).toBe(hashId)
  })

  test('covers MCP update_issue sets typeId on an existing issue', async () => {
    const { mcpCall, projectId, slug, token, workspaceId } = await seedOwnerMcpFixture()
    const { id: typeId } = await seedTaskType(workspaceId, { key: 'story', name: 'Story' })

    const createResp = await mcpCall({
      arguments: { projectId, title: 'No type yet' },
      name: 'create_issue',
    })
    const { id } = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    const updateResp = await mcpCall({ arguments: { id, typeId }, name: 'update_issue' })
    expect(updateResp.error).toBeUndefined()

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ type_id: Schema.String }))
    expect(issue.type_id).toBe(typeId)
  })

  test('covers MCP update_issue clears typeId with null', async () => {
    const { mcpCall, projectId, slug, token, workspaceId } = await seedOwnerMcpFixture()
    const { id: typeId } = await seedTaskType(workspaceId, { key: 'bug', name: 'Bug' })

    const createResp = await mcpCall({
      arguments: { projectId, title: 'Typed issue', typeId },
      name: 'create_issue',
    })
    const { id } = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    // oxlint-disable-next-line unicorn/no-null -- The tool must clear the persisted type when its argument is explicitly null.
    await mcpCall({ arguments: { id, typeId: null }, name: 'update_issue' })

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ type_id: Schema.Union([Schema.String, Schema.Null]) }))
    expect(issue.type_id).toBeNull()
  })
})
