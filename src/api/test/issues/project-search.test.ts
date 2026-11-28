import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedProject } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { TitleListResponse, readNativeJson } from '#api/test/response-json.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

describe('issues API', () => {
  test('handles GET /api/issues/search with projectId filters to that project', async () => {
    const { projectId, slug, token, workspaceId } = await seedScenarioFixture()
    const otherProject = await seedProject(workspaceId, 'SEC')
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ body: 'shared-term', projectId, title: 'Alpha project issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({
        body: 'shared-term',
        projectId: otherProject.id,
        title: 'Beta project issue',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi(`http://localhost/api/issues/search?q=shared-term&projectId=${projectId}`, {
      headers: authHeaders(token, slug),
    })
    const results = await readNativeJson(res, TitleListResponse)
    expect(results).toHaveLength(1)
    expect(results[0].title).toBe('Alpha project issue')
  })

  test('handles GET /api/issues/search returns project fields in results', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Field check issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi('http://localhost/api/issues/search?q=Field+check', {
      headers: authHeaders(token, slug),
    })
    const results = await readNativeJson(
      res,
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          number: Schema.Number,
          priority: Schema.String,
          project_key: Schema.String,
          status: Schema.String,
          title: Schema.String,
        }),
      ).pipe(Schema.mutable),
    )
    expect(results).toHaveLength(1)
    expect(results[0].project_key).toBe('PROJ')
    expect(results[0].status).toBeDefined()
    expect(results[0].priority).toBeDefined()
    expect(results[0].number).toBeDefined()
  })

  test('handles GET /api/issues/search returns 400 when query is missing', async () => {
    const { slug, token } = await seedScenarioFixture()
    const res = await fetchNativeApi('http://localhost/api/issues/search', {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(400)
  })

  test('handles GET /api/issues/search ranks by bm25 (title+body match scores higher than body-only)', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    // Issue with the term in both title AND body — higher bm25 score
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({
        body: 'authentication flow is broken',
        projectId,
        title: 'Authentication bug',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    // Issue with the term only in body — lower bm25 score
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({
        body: 'unrelated to authentication',
        projectId,
        title: 'Performance regression',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi('http://localhost/api/issues/search?q=authentication', {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(200)
    const results = await readNativeJson(res, TitleListResponse)
    expect(results).toHaveLength(2)
    expect(results[0].title).toBe('Authentication bug')
  })
})
