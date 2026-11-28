import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedMember, seedUser } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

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
