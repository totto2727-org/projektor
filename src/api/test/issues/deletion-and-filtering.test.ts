import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedFixture } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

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
})
