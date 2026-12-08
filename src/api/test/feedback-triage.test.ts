import { assert, describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { postSource, mintSource, seedFeedbackRow } from './feedback-source-fixture.ts'
import { env } from './fixture-api.ts'
import { authHeaders, seedGroupGrant, seedProject, seedProjectFixture, seedWorkspaceRoles } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { ErrorMessageResponse, IdResponse, readNativeJson } from './response-json.ts'

describe('feedback triage read/patch — triage listings', () => {
  test('handles GET lists feedback with the source name, filtered by status', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture, { name: 'Onboarding' })
    const src = await env.DB.prepare('SELECT id FROM feedback_sources WHERE project_id = ?')
      .bind(testFixture.projectId)
      .first<{ id: string }>()
    assert.exists(src)
    await seedFeedbackRow(src.id, testFixture, { body: 'a', status: 'new' })
    await seedFeedbackRow(src.id, testFixture, { body: 'b', status: 'reviewed' })

    const all = await fetchNativeApi(`http://localhost/api/projects/${testFixture.projectId}/feedback`, {
      headers: authHeaders(testFixture.token, testFixture.slug),
    })
    const allRows = await readNativeJson(
      all,
      Schema.Array(Schema.Struct({ sourceName: Schema.String, status: Schema.String })).pipe(Schema.mutable),
    )

    expect(allRows).toHaveLength(2)
    expect(allRows[0].sourceName).toBe('Onboarding')

    const filtered = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback?status=new`,
      {
        headers: authHeaders(testFixture.token, testFixture.slug),
      },
    )
    const rows = await readNativeJson(
      filtered,
      Schema.Array(Schema.Struct({ status: Schema.String })).pipe(Schema.mutable),
    )

    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('new')
  })

  test('handles GET 404s for a caller with no project access', async () => {
    const owner = await seedProjectFixture({ role: 'owner' })
    await mintSource(owner)
    // Different workspace
    const stranger = await seedProjectFixture({ role: 'owner' })
    const res = await fetchNativeApi(`http://localhost/api/projects/${owner.projectId}/feedback`, {
      headers: authHeaders(stranger.token, stranger.slug),
    })

    expect(res.status).toBe(404)
  })
})

describe('feedback triage read/patch — triage permissions and filters', () => {
  test('handles PATCH updates status for member+, 403 for viewer', async () => {
    const roles = await seedWorkspaceRoles()
    const proj = await seedProject(roles.workspace.id, 'TRI')
    await seedGroupGrant(roles.workspace.id, roles.member.user.id, proj.id, 'member')
    await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, proj.id, 'viewer')
    const create = await fetchNativeApi(
      `http://localhost/api/projects/${proj.id}/feedback-sources`,
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.owner.token, roles.workspace.slug),
        JSON.stringify({ name: 'S' }),
      ),
    )
    await create.json()
    const src = await env.DB.prepare('SELECT id FROM feedback_sources WHERE project_id = ?')
      .bind(proj.id)
      .first<{ id: string }>()
    assert.exists(src)
    const fbId = await seedFeedbackRow(src.id, { workspaceId: roles.workspace.id, projectId: proj.id })

    const viewerRes = await fetchNativeApi(
      `http://localhost/api/projects/${proj.id}/feedback/${fbId}`,
      requestOptionsWithBody(
        'PATCH',
        authHeaders(roles.viewer.token, roles.workspace.slug),
        JSON.stringify({ status: 'reviewed' }),
      ),
    )

    expect(viewerRes.status).toBe(403)

    const memberRes = await fetchNativeApi(
      `http://localhost/api/projects/${proj.id}/feedback/${fbId}`,
      requestOptionsWithBody(
        'PATCH',
        authHeaders(roles.member.token, roles.workspace.slug),
        JSON.stringify({ status: 'reviewed' }),
      ),
    )

    expect(memberRes.status).toBe(200)

    const row = await env.DB.prepare('SELECT status FROM feedback WHERE id = ?').bind(fbId).first<{ status: string }>()

    expect(row?.status).toBe('reviewed')
  })
})

describe('feedback triage read/patch — triage permissions and filters (continued)', () => {
  test('handles GET is readable by a viewer (read visibility, not a write action)', async () => {
    const testFixture = await seedProjectFixture({ role: 'viewer' })
    const rejected = await postSource(testFixture)

    expect(rejected.status).toBe(403)

    await readNativeJson(rejected, ErrorMessageResponse)
    const res = await fetchNativeApi(`http://localhost/api/projects/${testFixture.projectId}/feedback`, {
      headers: authHeaders(testFixture.token, testFixture.slug),
    })

    expect(res.status).toBe(200)
  })

  test('filters by sourceId', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture, { name: 'A' })
    await mintSource(testFixture, { name: 'B' })
    const sources = await env.DB.prepare('SELECT id, name FROM feedback_sources WHERE project_id = ? ORDER BY name')
      .bind(testFixture.projectId)
      .all<{ id: string; name: string }>()
    const [srcA, srcB] = sources.results
    await seedFeedbackRow(srcA.id, testFixture, { body: 'from a' })
    await seedFeedbackRow(srcB.id, testFixture, { body: 'from b' })

    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback?sourceId=${srcA.id}`,
      {
        headers: authHeaders(testFixture.token, testFixture.slug),
      },
    )
    const rows = await readNativeJson(
      res,
      Schema.Array(Schema.Struct({ sourceId: Schema.String })).pipe(Schema.mutable),
    )

    expect(rows).toHaveLength(1)
    expect(rows[0].sourceId).toBe(srcA.id)
  })

  test('handles PATCH rejects an invalid status value', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture)
    const src = await env.DB.prepare('SELECT id FROM feedback_sources WHERE project_id = ?')
      .bind(testFixture.projectId)
      .first<{ id: string }>()
    assert.exists(src)
    const fbId = await seedFeedbackRow(src.id, testFixture)

    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback/${fbId}`,
      requestOptionsWithBody(
        'PATCH',
        authHeaders(testFixture.token, testFixture.slug),
        JSON.stringify({ status: 'bogus' }),
      ),
    )

    expect(res.status).toBe(400)
  })
})

describe('feedback convert-to-issue — issue creation and permissions', () => {
  test('creates an issue, links it, marks feedback actioned (member+)', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture)
    const src = await env.DB.prepare('SELECT id FROM feedback_sources WHERE project_id = ?')
      .bind(testFixture.projectId)
      .first<{ id: string }>()
    assert.exists(src)
    const fbId = await seedFeedbackRow(src.id, testFixture, {
      body: 'The export button is broken',
    })

    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback/${fbId}/convert-to-issue`,
      {
        headers: authHeaders(testFixture.token, testFixture.slug),
        method: 'POST',
      },
    )

    expect(res.status).toBe(201)

    const issue = await readNativeJson(res, IdResponse)

    expect(isNonEmptyText(issue.id)).toBe(true)

    const row = await env.DB.prepare('SELECT status, linked_issue_id FROM feedback WHERE id = ?')
      .bind(fbId)
      .first<{ status: string; linked_issue_id: string | null }>()

    expect(row?.status).toBe('actioned')
    expect(row?.linked_issue_id).toBe(issue.id)
  })

  test('403s for a viewer', async () => {
    const roles = await seedWorkspaceRoles()
    const proj = await seedProject(roles.workspace.id, 'CVT')
    await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, proj.id, 'viewer')
    const create = await fetchNativeApi(
      `http://localhost/api/projects/${proj.id}/feedback-sources`,
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.owner.token, roles.workspace.slug),
        JSON.stringify({ name: 'S' }),
      ),
    )
    await create.json()
    const src = await env.DB.prepare('SELECT id FROM feedback_sources WHERE project_id = ?')
      .bind(proj.id)
      .first<{ id: string }>()
    assert.exists(src)
    const fbId = await seedFeedbackRow(src.id, { workspaceId: roles.workspace.id, projectId: proj.id })

    const res = await fetchNativeApi(`http://localhost/api/projects/${proj.id}/feedback/${fbId}/convert-to-issue`, {
      headers: authHeaders(roles.viewer.token, roles.workspace.slug),
      method: 'POST',
    })

    expect(res.status).toBe(403)
  })

  test('allows a member (write role, not just owner) to convert', async () => {
    const roles = await seedWorkspaceRoles()
    const proj = await seedProject(roles.workspace.id, 'CVM')
    await seedGroupGrant(roles.workspace.id, roles.member.user.id, proj.id, 'member')
    const create = await fetchNativeApi(
      `http://localhost/api/projects/${proj.id}/feedback-sources`,
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.owner.token, roles.workspace.slug),
        JSON.stringify({ name: 'S' }),
      ),
    )
    await create.json()
    const src = await env.DB.prepare('SELECT id FROM feedback_sources WHERE project_id = ?')
      .bind(proj.id)
      .first<{ id: string }>()
    assert.exists(src)
    const fbId = await seedFeedbackRow(
      src.id,
      { workspaceId: roles.workspace.id, projectId: proj.id },
      { body: 'Fix this' },
    )

    const res = await fetchNativeApi(`http://localhost/api/projects/${proj.id}/feedback/${fbId}/convert-to-issue`, {
      headers: authHeaders(roles.member.token, roles.workspace.slug),
      method: 'POST',
    })

    expect(res.status).toBe(201)
  })
})

describe('feedback convert-to-issue — generated titles and repeat conversions', () => {
  test('falls back to a rating-based title when there is no body', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture)
    const src = await env.DB.prepare('SELECT id FROM feedback_sources WHERE project_id = ?')
      .bind(testFixture.projectId)
      .first<{ id: string }>()
    const id = await runTestEffect(fixtureUuid)
    const now = currentEpochSeconds()
    assert.exists(src)
    await env.DB.prepare(
      `INSERT INTO feedback (id, source_id, workspace_id, project_id, rating, rating_scale, body, status, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, NULL, 'new', ?)`,
    )
      .bind(id, src.id, testFixture.workspaceId, testFixture.projectId, 1, 'thumbs', now)
      .run()

    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback/${id}/convert-to-issue`,
      {
        headers: authHeaders(testFixture.token, testFixture.slug),
        method: 'POST',
      },
    )

    expect(res.status).toBe(201)

    const issue = await readNativeJson(res, IdResponse)
    const issueRow = await env.DB.prepare('SELECT title FROM issues WHERE id = ?')
      .bind(issue.id)
      .first<{ title: string }>()

    expect(issueRow?.title).toBe('👍 Positive feedback')
  })

  test('rejects re-conversion of an already-actioned feedback row (409)', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture)
    const src = await env.DB.prepare('SELECT id FROM feedback_sources WHERE project_id = ?')
      .bind(testFixture.projectId)
      .first<{ id: string }>()
    assert.exists(src)
    const fbId = await seedFeedbackRow(src.id, testFixture, { body: 'Repeat me' })

    const first = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback/${fbId}/convert-to-issue`,
      {
        headers: authHeaders(testFixture.token, testFixture.slug),
        method: 'POST',
      },
    )

    expect(first.status).toBe(201)

    const second = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback/${fbId}/convert-to-issue`,
      {
        headers: authHeaders(testFixture.token, testFixture.slug),
        method: 'POST',
      },
    )

    expect(second.status).toBe(409)
  })
})
