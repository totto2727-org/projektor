import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

describe('issues API', () => {
  test('auto-increments issue number per project', async () => {
    const { listIssues, projectId, slug, token } = await seedScenarioFixture()
    await runInOrder(['Issue A', 'Issue B', 'Issue C'], async (title): Promise<void> => {
      await fetchNativeApi('http://localhost/api/issues', {
        body: JSON.stringify({ projectId, title }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
    })
    const { page } = await listIssues()
    const numbers = (page.items as { number: number }[])
      .map((issue) => issue.number)
      .toSorted((left, right) => left - right)
    expect(numbers).toStrictEqual([1, 2, 3])
  })

  test('concurrent creates in the same project receive distinct issue numbers', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const [res1, res2] = await Promise.all([
      fetchNativeApi('http://localhost/api/issues', {
        body: JSON.stringify({ projectId, title: 'Concurrent A' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      }),
      fetchNativeApi('http://localhost/api/issues', {
        body: JSON.stringify({ projectId, title: 'Concurrent B' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      }),
    ])
    expect(res1.status).toBe(201)
    expect(res2.status).toBe(201)
    const { number: n1 } = await readNativeJson(res1, Schema.Struct({ number: Schema.Number }))
    const { number: n2 } = await readNativeJson(res2, Schema.Struct({ number: Schema.Number }))
    expect(n1).not.toBe(n2)
  })

  test('handles PATCH /api/issues/:id updates status', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'To update' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id } = await readNativeJson(createRes, IdResponse)

    const patchRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      body: JSON.stringify({ status: 'in_progress' }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })
    expect(patchRes.status).toBe(200)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ status: Schema.String }))
    expect(issue.status).toBe('in_progress')
  })
})
