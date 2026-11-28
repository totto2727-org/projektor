import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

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
