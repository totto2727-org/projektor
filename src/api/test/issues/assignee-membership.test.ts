import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedFixture, seedMember, seedUser, toolError } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'

import { seedOwnerMcpFixture } from './scenario-fixture.ts'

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
