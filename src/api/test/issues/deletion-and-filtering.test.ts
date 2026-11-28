import { Schema } from 'effect'
import { describe, expect, test, beforeAll } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import {
  authHeaders,
  seedFixture,
  seedIssue,
  seedTaskType,
  seedMember,
  seedUser,
  toolError,
  seedProject,
  seedGroupGrant,
} from '#api/test/helpers.ts'
import { raiseCatalogRateLimit, rpc } from '#api/test/mcp/arg-validation-scenario-fixture.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson, parseNativeMcpText, readNativeMcpResultText } from '#api/test/response-json.ts'

import { seedScenarioFixture, seedOwnerMcpFixture } from './scenario-fixture.ts'

describe('issues API', () => {
  test('handles DELETE /api/issues/:id removes the issue', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'To delete' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id } = await readNativeJson(createRes, IdResponse)

    await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
      method: 'DELETE',
    })

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    expect(getRes.status).toBe(404)
  })

  test('filters issues by status', async () => {
    const { listIssues, projectId, slug, token } = await seedScenarioFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Backlog item' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'In progress item' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id } = await readNativeJson(createRes, IdResponse)
    await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      body: JSON.stringify({ status: 'in_progress' }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })

    const { page } = await listIssues('http://localhost/api/issues?status=in_progress')
    expect(page.items).toHaveLength(1)
    expect((page.items[0] as { title: string }).title).toBe('In progress item')
  })

  test('rejects requests from non-members', async () => {
    const { slug } = await seedScenarioFixture()
    const other = await seedFixture()
    const res = await fetchNativeApi('http://localhost/api/issues', {
      headers: authHeaders(other.token, slug),
    })
    expect(res.status).toBe(403)
  })

  test('noParent=true returns only issues without a parent', async () => {
    const { listIssues, projectId, slug, token } = await seedScenarioFixture()
    const r1 = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Parent issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: parentId } = await readNativeJson(r1, IdResponse)

    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ parentId, projectId, title: 'Child issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page } = await listIssues('http://localhost/api/issues?noParent=true')
    expect(page.items).toHaveLength(1)
    expect((page.items[0] as { title: string }).title).toBe('Parent issue')
  })

  test('excludeTypeIds drops issues of those types but keeps untyped ones (PROJ-202)', async () => {
    const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
    const epic = await seedTaskType(workspaceId, { key: 'epic', name: 'Epic' })
    await seedIssue(workspaceId, projectId, userId, { title: 'An epic', typeId: epic.id })
    await seedIssue(workspaceId, projectId, userId, { title: 'A plain issue' })

    const { page } = await listIssues(`http://localhost/api/issues?excludeTypeIds=${epic.id}`)
    const titles = (page.items as { title: string }[]).map((issue) => issue.title).toSorted()
    // The epic is excluded; the untyped (NULL type_id) issue must NOT be dropped.
    expect(titles).toStrictEqual(['A plain issue'])
  })
})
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
describe('covers PROJ-920: MCP tool arguments are type-checked before the handler runs', () => {
  beforeAll(raiseCatalogRateLimit)

  test('keeps group and project clear values flowing through MCP', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const project = await seedProject(testFixture.workspace.id)
    const { groupId } = await seedGroupGrant(testFixture.workspace.id, testFixture.user.id, project.id)

    const setDescription = await rpc(testFixture.workspace.id, headers, {
      name: 'update_group',
      arguments: { description: 'temporary description', id: groupId },
    })
    expect(toolError(setDescription)).toBeUndefined()
    const clearDescription = await rpc(testFixture.workspace.id, headers, {
      name: 'update_group',
      // oxlint-disable-next-line unicorn/no-null -- An explicit update clears the persisted group description.
      arguments: { description: null, id: groupId },
    })
    expect(toolError(clearDescription)).toBeUndefined()
    const group = await env.DB.prepare('SELECT description FROM user_groups WHERE id = ?')
      .bind(groupId)
      .first<{ description: string | null }>()
    expect(group?.description).toBeNull()

    const projectSet = await rpc(testFixture.workspace.id, headers, {
      name: 'update_project',
      arguments: { agentWipLimit: 5, id: project.id },
    })

    const projectClear = await rpc(testFixture.workspace.id, headers, {
      name: 'update_project',
      // oxlint-disable-next-line unicorn/no-null -- An explicit update clears the stored project work-in-progress limit.
      arguments: { agentWipLimit: null, id: project.id },
    })

    const projectRow = await env.DB.prepare('SELECT agent_wip_limit FROM projects WHERE id = ?')
      .bind(project.id)
      .first<{ agent_wip_limit: number | null }>()
    expect([toolError(projectSet), toolError(projectClear)]).toStrictEqual([undefined, undefined])
    expect(projectRow?.agent_wip_limit).toBeNull()
  })

  test('accepts nullable create_issue fields declared by the MCP schema', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const project = await seedProject(testFixture.workspace.id)
    const res = await rpc(testFixture.workspace.id, headers, {
      name: 'create_issue',
      arguments: {
        projectId: project.id,
        title: 'Nullable create inputs',
        // oxlint-disable-next-line unicorn/no-null -- The create tool declares the supplied status ID nullable.
        statusId: null,
        // oxlint-disable-next-line unicorn/no-null -- The create tool declares the supplied parent ID nullable.
        parentId: null,
        // oxlint-disable-next-line unicorn/no-null -- The create tool declares the supplied type ID nullable.
        typeId: null,
      },
    })
    expect(toolError(res)).toBeUndefined()
  })
})
