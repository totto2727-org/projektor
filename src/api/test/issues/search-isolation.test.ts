import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedFixture, seedProject } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { JsonListResponse, TitleListResponse, readNativeJson } from '#api/test/response-json.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

describe('issues API', () => {
  test('handles GET /api/issues/search FTS workspace isolation prevents cross-tenant results', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    // Seed an issue in the primary workspace
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ body: '', projectId, title: 'Primary workspace fts-sentinel' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    // Seed the same term in a completely separate workspace
    const other = await seedFixture()
    const otherProject = await seedProject(other.workspace.id, 'OTH')
    await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        authHeaders(other.token, other.workspace.slug),
        JSON.stringify({
          body: '',
          projectId: otherProject.id,
          title: 'Other workspace fts-sentinel',
        }),
      ),
    )

    // Search from the primary workspace must not see the other workspace's issue
    const res = await fetchNativeApi('http://localhost/api/issues/search?q=fts-sentinel', {
      headers: authHeaders(token, slug),
    })
    const results = await readNativeJson(res, TitleListResponse)
    expect(results).toHaveLength(1)
    expect(results[0].title).toBe('Primary workspace fts-sentinel')
  })

  test('handles GET /api/issues/search returns empty results for whitespace-only query', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Noise issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const res = await fetchNativeApi('http://localhost/api/issues/search?q=+++', {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(200)
    const results = await readNativeJson(res, JsonListResponse)
    expect(results).toHaveLength(0)
  })

  test('handles GET /api/issues/search returns empty results for punctuation-only query', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Noise issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const res = await fetchNativeApi('http://localhost/api/issues/search?q=!!!', {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(200)
    const results = await readNativeJson(res, JsonListResponse)
    expect(results).toHaveLength(0)
  })
})
