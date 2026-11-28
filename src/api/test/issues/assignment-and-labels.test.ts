import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import {
  authHeaders,
  seedMember,
  seedUser,
  seedFixture,
  toolError,
  seedGroupGrant,
  seedProject,
  seedWorkspaceRoles,
  seedCustomFieldDef,
  seedCustomFieldValue,
  seedIssue,
  seedProjectFixture,
} from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import {
  IdResponse,
  readNativeJson,
  JsonRecordResponse,
  RecordItemsResponse,
  parseNativeMcpText,
  readNativeMcpResultText,
} from '#api/test/response-json.ts'

import { seedScenarioFixture, seedOwnerMcpFixture, callIssueFixtureMcpTool } from './scenario-fixture.ts'

describe('issues API', () => {
  test('handles POST with assigneeId and labels persists them', async () => {
    const { projectId, slug, token, workspaceId } = await seedScenarioFixture()
    const assignee = await seedUser('assignee@example.com')
    await seedMember(workspaceId, assignee.id)

    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Assigned', assigneeId: assignee.id, labels: ['bug', 'urgent'] }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(201)
    const { id } = await readNativeJson(res, IdResponse)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ assignee_id: Schema.String, labels: Schema.String }))
    expect(issue.assignee_id).toBe(assignee.id)
    expect(JSON.parse(issue.labels)).toStrictEqual(['bug', 'urgent'])
  })

  test('handles PATCH with assigneeId (camelCase) updates the assignee', async () => {
    const { projectId, slug, token, workspaceId } = await seedScenarioFixture()
    const assignee = await seedUser('patch-assignee@example.com')
    await seedMember(workspaceId, assignee.id)

    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Unassigned' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id } = await readNativeJson(createRes, IdResponse)

    const patchRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      body: JSON.stringify({ assigneeId: assignee.id }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })
    expect(patchRes.status).toBe(200)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ assignee_id: Schema.String }))
    expect(issue.assignee_id).toBe(assignee.id)
  })

  test('handles PATCH with labels updates labels', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ labels: ['old'], projectId, title: 'Label test' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id } = await readNativeJson(createRes, IdResponse)

    await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      body: JSON.stringify({ labels: ['new', 'tag'] }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ labels: Schema.String }))
    expect(JSON.parse(issue.labels)).toStrictEqual(['new', 'tag'])
  })

  test('filters issues by assignee', async () => {
    const { listIssues, projectId, slug, token, workspaceId } = await seedScenarioFixture()
    const assignee = await seedUser('filter-assignee@example.com')
    await seedMember(workspaceId, assignee.id)

    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Unassigned issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Assigned issue', assigneeId: assignee.id }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page } = await listIssues(`http://localhost/api/issues?assignee=${assignee.id}`)
    expect(page.items).toHaveLength(1)
    expect((page.items[0] as { title: string }).title).toBe('Assigned issue')
  })
})
describe('issues — assignee workspace membership (PROJ-785)', () => {
  test('covers REST POST rejects an assigneeId from another workspace with 400', async () => {
    const { projectId, slug, token } = await seedOwnerMcpFixture()
    const otherFixture = await seedFixture()
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Bad assignee', assigneeId: otherFixture.user.id }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(400)
    const fieldErrors = Schema.Record(Schema.String, Schema.Array(Schema.String))
    const bodyShape = Schema.Struct({
      error: Schema.Struct({
        fieldErrors,
      }),
    })
    const body = await readNativeJson(res, bodyShape)
    expect(body.error.fieldErrors.assigneeId).toBeDefined()
  })

  test('covers REST POST accepts an assigneeId that is a real workspace member', async () => {
    const { projectId, slug, token, workspaceId } = await seedOwnerMcpFixture()
    const assignee = await seedUser('proj785-member@example.com')
    await seedMember(workspaceId, assignee.id)
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Good assignee', assigneeId: assignee.id }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(201)
  })

  test('covers REST PATCH rejects reassigning to a user from another workspace with 400', async () => {
    const { projectId, slug, token } = await seedOwnerMcpFixture()
    const otherFixture = await seedFixture()
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'To reassign' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id } = await readNativeJson(createRes, IdResponse)

    const patchRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      body: JSON.stringify({ assigneeId: otherFixture.user.id }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })
    expect(patchRes.status).toBe(400)
  })

  test('covers REST PATCH null clears the assignee without a membership check', async () => {
    const { projectId, slug, token, workspaceId } = await seedOwnerMcpFixture()
    const assignee = await seedUser('proj785-clear@example.com')
    await seedMember(workspaceId, assignee.id)
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Will be cleared', assigneeId: assignee.id }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id } = await readNativeJson(createRes, IdResponse)

    const patchRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      // oxlint-disable-next-line unicorn/no-null -- PATCH clears the assignment without validating a new member.
      body: JSON.stringify({ assigneeId: null }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })
    expect(patchRes.status).toBe(200)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(
      getRes,
      Schema.Struct({ assignee_id: Schema.Union([Schema.String, Schema.Null]) }),
    )
    expect(issue.assignee_id).toBeNull()
  })

  test('covers MCP create_issue rejects an assigneeId from another workspace', async () => {
    const { mcpCall, projectId } = await seedOwnerMcpFixture()
    const otherFixture = await seedFixture()
    const res = await mcpCall({
      arguments: { assigneeId: otherFixture.user.id, projectId, title: 'Bad assignee via MCP' },
      name: 'create_issue',
    })
    expect(res.error).toBeUndefined()
    expect(toolError(res)?.code).toBe('validation')
    expect(toolError(res)?.fields?.assigneeId).toBeDefined()
  })
})
describe('issues role guards', () => {
  test('viewer cannot create an issue (403)', async () => {
    const roles = await seedWorkspaceRoles()
    const project = await seedProject(roles.workspace.id)
    // PROJ-311: a viewer grant makes the project visible; the write is still denied.
    await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, project.id, 'viewer')

    const res = await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.viewer.token, roles.workspace.slug),
        JSON.stringify({ projectId: project.id, title: 'Should fail' }),
      ),
    )
    expect(res.status).toBe(403)
  })

  test('viewer cannot update an issue (403)', async () => {
    const roles = await seedWorkspaceRoles()
    const project = await seedProject(roles.workspace.id)
    await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, project.id, 'viewer')

    const createRes = await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.owner.token, roles.workspace.slug),
        JSON.stringify({ projectId: project.id, title: 'Issue to patch' }),
      ),
    )
    const { id } = await readNativeJson(createRes, IdResponse)

    const patchRes = await fetchNativeApi(
      `http://localhost/api/issues/${id}`,
      requestOptionsWithBody(
        'PATCH',
        authHeaders(roles.viewer.token, roles.workspace.slug),
        JSON.stringify({ title: 'Hacked' }),
      ),
    )
    expect(patchRes.status).toBe(403)
  })

  test('member cannot delete an issue (403)', async () => {
    const roles = await seedWorkspaceRoles()
    const project = await seedProject(roles.workspace.id)

    const createRes = await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.owner.token, roles.workspace.slug),
        JSON.stringify({ projectId: project.id, title: 'Issue to delete' }),
      ),
    )
    const { id } = await readNativeJson(createRes, IdResponse)

    const deleteRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(roles.member.token, roles.workspace.slug),
      method: 'DELETE',
    })
    expect(deleteRes.status).toBe(403)
  })

  test('owner can delete an issue', async () => {
    const roles = await seedWorkspaceRoles()
    const project = await seedProject(roles.workspace.id)

    const createRes = await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.owner.token, roles.workspace.slug),
        JSON.stringify({ projectId: project.id, title: 'Issue to delete' }),
      ),
    )
    const { id } = await readNativeJson(createRes, IdResponse)

    const deleteRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(roles.owner.token, roles.workspace.slug),
      method: 'DELETE',
    })
    expect(deleteRes.status).toBe(200)
  })
})
describe('covers PROJ-931 — compact MCP responses', () => {
  test('get_issue keeps non-empty links/customFields/rollup/assignee/parent/labels', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const assignee = await seedUser('proj931-assignee@example.com')
    await seedMember(workspaceId, assignee.id)
    const parent = await seedIssue(workspaceId, projectId, userId, { title: 'Parent' })
    const field = await seedCustomFieldDef(workspaceId, { key: 'proj931_cf', type: 'text' })
    const { id: childId } = await seedIssue(workspaceId, projectId, userId, {
      assigneeId: assignee.id,
      parentId: parent.id,
      title: 'Child with everything',
    })
    await seedCustomFieldValue(childId, field.id, 'hello')
    await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { id: childId, labels: ['bug'] },
      name: 'update_issue',
    })
    await seedIssue(workspaceId, projectId, userId, { parentId: parent.id, title: 'Grandchild' })

    const parentRes = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { id: parent.id },
      name: 'get_issue',
    })
    const parentIssue = parseNativeMcpText(readNativeMcpResultText(parentRes.result), JsonRecordResponse)
    expect(parentIssue.rollup).toStrictEqual({
      byStatus: { backlog: 2 },
      done: 0,
      remaining: 2,
      total: 2,
    })

    const childRes = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { id: childId }, name: 'get_issue' })
    const child = parseNativeMcpText(readNativeMcpResultText(childRes.result), JsonRecordResponse)
    expect(child.assignee_id).toBe(assignee.id)
    expect(child.parent_id).toBe(parent.id)
    expect(child.customFields).toStrictEqual([expect.objectContaining({ key: 'proj931_cf', value: 'hello' })])
    expect(child.labels).toStrictEqual(['bug'])
  })

  test('list_issues items are compacted the same way as get_issue', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    await seedIssue(workspaceId, projectId, userId, { title: 'Compact list item' })
    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { includeRollups: true },
      name: 'list_issues',
    })
    expect(res.error).toBeUndefined()
    const page = parseNativeMcpText(readNativeMcpResultText(res.result), RecordItemsResponse)
    expect(page.items[0]).not.toHaveProperty('rollup')
    expect(page.items[0]).not.toHaveProperty('customFields')
    expect(page.items[0]).not.toHaveProperty('assignee_id')
  })

  test('fields:[...] returns only the named fields', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const { id } = await seedIssue(workspaceId, projectId, userId, {
      priority: 'high',
      title: 'Fields test',
    })
    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { fields: ['id', 'title', 'priority'], id },
      name: 'get_issue',
    })
    expect(res.error).toBeUndefined()
    const issue = parseNativeMcpText(readNativeMcpResultText(res.result), JsonRecordResponse)
    expect(Object.keys(issue).toSorted()).toStrictEqual(['id', 'priority', 'title'])
    expect(issue.title).toBe('Fields test')
  })
})
