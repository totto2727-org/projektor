import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedFixture, seedProject } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { TitleListResponse, readNativeJson } from '#api/test/response-json.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

describe('issues API', () => {
  test('handles GET /api/issues/search finds issues by title keyword', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({
        body: 'Login fails on Safari',
        projectId,
        title: 'Authentication bug',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({
        body: 'Slow query on dashboard',
        projectId,
        title: 'Performance regression',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi('http://localhost/api/issues/search?q=Authentication', {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(200)
    const results = await readNativeJson(res, TitleListResponse)
    expect(results).toHaveLength(1)
    expect(results[0].title).toBe('Authentication bug')
  })

  test('handles GET /api/issues/search finds issues by body keyword', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ body: 'Contains wrangler reference', projectId, title: 'Some issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ body: 'Unrelated content', projectId, title: 'Other issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi('http://localhost/api/issues/search?q=wrangler', {
      headers: authHeaders(token, slug),
    })
    const results = await readNativeJson(res, TitleListResponse)
    expect(results).toHaveLength(1)
    expect(results[0].title).toBe('Some issue')
  })

  test('handles GET /api/issues/search respects workspace scoping', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ body: 'unique-sentinel', projectId, title: 'Workspace A issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const other = await seedFixture()
    const otherProject = await seedProject(other.workspace.id, 'OTH')
    await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        authHeaders(other.token, other.workspace.slug),
        JSON.stringify({
          body: 'unique-sentinel',
          projectId: otherProject.id,
          title: 'Workspace B issue',
        }),
      ),
    )

    const res = await fetchNativeApi('http://localhost/api/issues/search?q=unique-sentinel', {
      headers: authHeaders(token, slug),
    })
    const results = await readNativeJson(res, TitleListResponse)
    expect(results).toHaveLength(1)
    expect(results[0].title).toBe('Workspace A issue')
  })
})
