import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { env } from './fixture-api.ts'
import { authHeaders } from './helpers.ts'
import { seedScenarioFixture } from './issues/scenario-fixture.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { IdResponse, readNativeJson } from './response-json.ts'

describe('issues API', () => {
  test('handles GET /api/issues returns empty list initially', async () => {
    const { listIssues } = await seedScenarioFixture()
    const { res, page } = await listIssues()
    expect(res.status).toBe(200)
    expect(Array.isArray(page.items)).toBe(true)
    expect(page.items).toHaveLength(0)
    expect(page.nextCursor).toBeNull()
  })

  test('handles POST /api/issues creates an issue', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ priority: 'high', projectId, title: 'First issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(201)
    const body = await readNativeJson(res, IdResponse)
    expect(body.id).toMatch(/./su)
  })

  /*
   * PROJ-396: author_kind is stamped from the authenticated principal type, not a
   * caller-supplied field — same convention as issue_comments.author_kind (PROJ-328).
   * Tests authenticate over Bearer tokens (see authHeaders), same as agents.
   */
  test('stamps author_kind from the auth transport, not a caller-supplied field', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Author kind test' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(201)
    const body = await readNativeJson(res, IdResponse)

    const row = await env.DB.prepare('SELECT author_kind FROM issues WHERE id = ?')
      .bind(body.id)
      .first<{ author_kind: string | null }>()
    expect(row?.author_kind).toBe('agent')
  })

  test('covers PROJ-712: rejects an unrecognized field (e.g. a spoofed authorKind) instead of silently ignoring it', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ authorKind: 'human', projectId, title: 'Author kind test' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(400)
  })

  test('handles POST then GET returns the created issue', async () => {
    const { listIssues, projectId, slug, token } = await seedScenarioFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Visible issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page } = await listIssues()
    expect(page.items).toHaveLength(1)
    expect(page.items[0].title).toBe('Visible issue')
  })

  test('exposes a resolvable url on list items and single-issue fetches (PROJ-307)', async () => {
    const { listIssues, projectId, slug, token } = await seedScenarioFixture()
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Wiki full-text search' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const created = await readNativeJson(createRes, Schema.Struct({ id: Schema.String, number: Schema.Number }))

    const { page } = await listIssues()
    expect(page.items[0].url).toBe(`/projects/PROJ/issues/${created.number}/wiki-full-text-search`)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${created.id}`, {
      headers: authHeaders(token, slug),
    })
    const fetched = await readNativeJson(getRes, Schema.Struct({ url: Schema.String }))
    expect(fetched.url).toBe(`/projects/PROJ/issues/${created.number}/wiki-full-text-search`)
  })
})
