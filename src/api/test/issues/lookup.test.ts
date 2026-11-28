import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedIssue, seedProject } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { readNativeJson } from '#api/test/response-json.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

describe('issues API', () => {
  test('handles GET /api/issues/:id returns 404 for unknown id', async () => {
    const { slug, token } = await seedScenarioFixture()
    const res = await fetchNativeApi(`http://localhost/api/issues/${await runTestEffect(fixtureUuid)}`, {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(404)
  })

  test('handles GET /api/issues/KEY-NUMBER looks up by ref', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    // The beforeEach hook seeds a project with key='PROJ'; first issue in it is PROJ-1
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Ref issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(createRes.status).toBe(201)

    const getRes = await fetchNativeApi('http://localhost/api/issues/PROJ-1', {
      headers: authHeaders(token, slug),
    })
    expect(getRes.status).toBe(200)
    const issue = await readNativeJson(getRes, Schema.Struct({ project_key: Schema.String, title: Schema.String }))
    expect(issue.title).toBe('Ref issue')
    expect(issue.project_key).toBe('PROJ')
  })

  test('handles GET /api/issues/KEY-NUMBER resolves for a project key containing digits (PROJ-440)', async () => {
    const { slug, token, workspaceId } = await seedScenarioFixture()
    const digitProject = await seedProject(workspaceId, 'WEB2')
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId: digitProject.id, title: 'Digit-key ref issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(createRes.status).toBe(201)
    const created = await readNativeJson(createRes, Schema.Struct({ id: Schema.String, number: Schema.Number }))

    const getRes = await fetchNativeApi(`http://localhost/api/issues/WEB2-${created.number}`, {
      headers: authHeaders(token, slug),
    })
    expect(getRes.status).toBe(200)
    const issue = await readNativeJson(getRes, Schema.Struct({ project_key: Schema.String, title: Schema.String }))
    expect(issue).toMatchObject({ project_key: 'WEB2', title: 'Digit-key ref issue' })

    const commentsRes = await fetchNativeApi(`http://localhost/api/issues/WEB2-${created.number}/comments`, {
      headers: authHeaders(token, slug),
    })
    expect(commentsRes.status).toBe(200)

    const linksRes = await fetchNativeApi(`http://localhost/api/issues/WEB2-${created.number}/links`, {
      headers: authHeaders(token, slug),
    })
    expect(linksRes.status).toBe(200)
  })

  test('handles GET /api/issues/:ref with an absurdly long number is a 404, not a 500 (PROJ-440)', async () => {
    const { slug, token } = await seedScenarioFixture()
    const res = await fetchNativeApi(`http://localhost/api/issues/PROJ-${'9'.repeat(400)}`, {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(404)
  })

  test('handles GET /api/issues/:id includes project_key (PROJ-226 tab title regression)', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedScenarioFixture()
    const created = await seedIssue(workspaceId, projectId, userId, { title: 'By id' })

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${created.id}`, {
      headers: authHeaders(token, slug),
    })
    expect(getRes.status).toBe(200)
    const issue = await readNativeJson(getRes, Schema.Struct({ project_key: Schema.String }))
    expect(issue.project_key).toBe('PROJ')
  })
})
