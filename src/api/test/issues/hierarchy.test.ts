import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedIssue } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

describe('issues API', () => {
  // ---- Hierarchy (parent_id) tests ----

  test('handles POST creates a child issue with parentId', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const parentRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Parent issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: parentId } = await readNativeJson(parentRes, IdResponse)

    const childRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ parentId, projectId, title: 'Child issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(childRes.status).toBe(201)
    const { id: childId } = await readNativeJson(childRes, IdResponse)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${childId}`, {
      headers: authHeaders(token, slug),
    })
    const child = await readNativeJson(getRes, Schema.Struct({ parent_id: Schema.String }))
    expect(child.parent_id).toBe(parentId)
  })

  test('handles GET issue includes rollup of child status counts', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedScenarioFixture()
    const parentRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Parent for rollup' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: parentId } = await readNativeJson(parentRes, IdResponse)

    // Create 3 children: 2 backlog, 1 done
    await seedIssue(workspaceId, projectId, userId, { parentId, status: 'backlog' })
    await seedIssue(workspaceId, projectId, userId, { parentId, status: 'backlog' })
    await seedIssue(workspaceId, projectId, userId, { parentId, status: 'done' })

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${parentId}`, {
      headers: authHeaders(token, slug),
    })
    const issueShape = Schema.Struct({
      rollup: Schema.Struct({ byStatus: Schema.Record(Schema.String, Schema.Number), total: Schema.Number }),
    })
    const issue = await readNativeJson(getRes, issueShape)
    expect(issue.rollup.total).toBe(3)
    expect(issue.rollup.byStatus.backlog).toBe(2)
    expect(issue.rollup.byStatus.done).toBe(1)
  })

  test('handles GET issue with no children returns empty rollup', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Childless issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id } = await readNativeJson(createRes, IdResponse)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issueShape = Schema.Struct({
      rollup: Schema.Struct({ byStatus: Schema.Record(Schema.String, Schema.Number), total: Schema.Number }),
    })
    const issue = await readNativeJson(getRes, issueShape)
    expect(issue.rollup.total).toBe(0)
    expect(issue.rollup.byStatus).toStrictEqual({})
  })
})
