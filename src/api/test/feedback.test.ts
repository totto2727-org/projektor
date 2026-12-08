import { assert, describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'

import { mintSource, seedFeedbackRow } from './feedback-source-fixture.ts'
import { env } from './fixture-api.ts'
import { authHeaders, seedProject, seedProjectFixture, seedWorkspaceRoles } from './helpers.ts'
import { stringifyOrderedFields, fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { IdResponse, readNativeJson } from './response-json.ts'

const seedTwoProjectsSameWorkspace = async function seedTwoProjectsSameWorkspace(): Promise<{
  roles: Awaited<ReturnType<typeof seedWorkspaceRoles>>
  projA: Awaited<ReturnType<typeof seedProject>>
  projB: Awaited<ReturnType<typeof seedProject>>
  sourceId: string
}> {
  const roles = await seedWorkspaceRoles()
  const projA = await seedProject(roles.workspace.id, 'PA')
  const projB = await seedProject(roles.workspace.id, 'PB')
  const created = await fetchNativeApi(
    `http://localhost/api/projects/${projA.id}/feedback-sources`,
    requestOptionsWithBody(
      'POST',
      authHeaders(roles.owner.token, roles.workspace.slug),
      JSON.stringify({ name: "A's source" }),
    ),
  )
  const { id: sourceId } = await readNativeJson(created, IdResponse)
  return { roles, projA, projB, sourceId }
}

const seedRevokedSource = async function seedRevokedSource(
  fixture: Readonly<{ projectId: string; token: string; slug: string }>,
): Promise<string> {
  const created = await fetchNativeApi(
    `http://localhost/api/projects/${fixture.projectId}/feedback-sources`,
    requestOptionsWithBody('POST', authHeaders(fixture.token, fixture.slug), JSON.stringify({ name: 'Doomed' })),
  )
  const { id } = await readNativeJson(created, IdResponse)
  await fetchNativeApi(`http://localhost/api/projects/${fixture.projectId}/feedback-sources/${id}`, {
    headers: authHeaders(fixture.token, fixture.slug),
    method: 'DELETE',
  })
  return id
}

describe('feedback migration', () => {
  test('creates feedback_sources and feedback tables', async () => {
    const src = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='feedback_sources'",
    ).first<{ name: string }>()

    expect(src?.name).toBe('feedback_sources')

    const fb = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='feedback'").first<{
      name: string
    }>()

    expect(fb?.name).toBe('feedback')
  })
})

describe('feedback sources REST — source creation and listings', () => {
  test('creates a source (owner) and returns a one-time token', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback-sources`,
      requestOptionsWithBody(
        'POST',
        authHeaders(testFixture.token, testFixture.slug),
        stringifyOrderedFields([
          ['name', 'Onboarding survey'],
          ['allowedOrigins', ['https://acme.test']],
        ]),
      ),
    )

    expect(res.status).toBe(201)

    const body = await readNativeJson(res, Schema.Struct({ id: Schema.String, token: Schema.String }))

    expect(isNonEmptyText(body.id)).toBe(true)
    expect(isNonEmptyText(body.token)).toBe(true)
  })
})

describe('feedback sources REST — source creation and listings (continued)', () => {
  test('rejects source creation by a member (403)', async () => {
    const testFixture = await seedProjectFixture({ role: 'member' })
    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback-sources`,
      requestOptionsWithBody('POST', authHeaders(testFixture.token, testFixture.slug), JSON.stringify({ name: 'X' })),
    )

    expect(res.status).toBe(403)
  })

  test.each([
    {
      configuration: 'omitted',
      description: Schema.optionalKey(Schema.String),
      allowedOrigins: Schema.optionalKey(Schema.Array(Schema.String)),
    },
    {
      configuration: 'explicitly empty',
      fields: { description: '', allowedOrigins: [] },
      description: Schema.Literal(''),
      allowedOrigins: Schema.Tuple([]),
    },
  ])('lists sources with $configuration configuration and never exposes the raw token', async (entry) => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const url = `http://localhost/api/projects/${testFixture.projectId}/feedback-sources`
    const headers = authHeaders(testFixture.token, testFixture.slug)
    const start = currentEpochSeconds()
    const created = await fetchNativeApi(
      url,
      requestOptionsWithBody(
        'POST',
        headers,
        JSON.stringify({
          name: 'NPS',
          ...entry.fields,
        }),
      ),
    )

    expect(created.status).toBe(201)

    const { id, token } = await readNativeJson(created, Schema.Struct({ id: Schema.String, token: Schema.String }))
    const createdAt = Schema.Int.check(Schema.isBetween({ minimum: start, maximum: currentEpochSeconds() }))
    const revokedAt = Schema.optionalKey(Schema.Number)

    const res = await fetchNativeApi(url, { headers })

    expect(res.status).toBe(200)

    const list = await readNativeJson(
      res,
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          description: entry.description,
          allowedOrigins: entry.allowedOrigins,
          isActive: Schema.Boolean,
          tokenPreview: Schema.String,
          createdAt,
          revokedAt,
        }),
      ).pipe(Schema.mutable),
    )

    expect(list).toStrictEqual([
      {
        id,
        isActive: true,
        name: 'NPS',
        ...entry.fields,
        tokenPreview: list[0].tokenPreview,
        createdAt: list[0].createdAt,
      },
    ])
    expect(list[0].tokenPreview.length).toBeLessThan(token.length)
    expect(JSON.stringify(list)).not.toContain(token)
  })
})

describe('feedback sources REST — source updates and revocation', () => {
  test('updates name/description/isActive (owner)', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const created = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback-sources`,
      requestOptionsWithBody('POST', authHeaders(testFixture.token, testFixture.slug), JSON.stringify({ name: 'Old' })),
    )
    const { id } = await readNativeJson(created, IdResponse)

    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback-sources/${id}`,
      requestOptionsWithBody(
        'PATCH',
        authHeaders(testFixture.token, testFixture.slug),
        JSON.stringify({ isActive: false, name: 'New' }),
      ),
    )

    expect(res.status).toBe(200)

    const row = await env.DB.prepare('SELECT name, is_active FROM feedback_sources WHERE id = ?')
      .bind(id)
      .first<{ name: string; is_active: number }>()

    expect(row?.name).toBe('New')
    expect(row?.is_active).toBe(0)
  })

  test('revoke stamps revoked_at (owner); member is 403', async () => {
    const roles = await seedWorkspaceRoles()
    const proj = await seedProject(roles.workspace.id, 'FBK')
    const create = await fetchNativeApi(
      `http://localhost/api/projects/${proj.id}/feedback-sources`,
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.owner.token, roles.workspace.slug),
        JSON.stringify({ name: 'S' }),
      ),
    )
    const { id } = await readNativeJson(create, IdResponse)

    const memberRes = await fetchNativeApi(`http://localhost/api/projects/${proj.id}/feedback-sources/${id}`, {
      headers: authHeaders(roles.member.token, roles.workspace.slug),
      method: 'DELETE',
    })

    expect(memberRes.status).toBe(403)

    const ownerRes = await fetchNativeApi(`http://localhost/api/projects/${proj.id}/feedback-sources/${id}`, {
      headers: authHeaders(roles.owner.token, roles.workspace.slug),
      method: 'DELETE',
    })

    expect(ownerRes.status).toBe(200)

    const row = await env.DB.prepare('SELECT revoked_at FROM feedback_sources WHERE id = ?')
      .bind(id)
      .first<{ revoked_at: number | null }>()

    expect(row?.revoked_at).not.toBeNull()
  })
})

describe('covers PROJ-390: path params win over body-supplied ids', () => {
  test('handles PATCH feedback status ignores a body-supplied projectId/feedbackId', async () => {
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
        JSON.stringify({
          feedbackId: '00000000-0000-0000-0000-000000000000',
          projectId: '00000000-0000-0000-0000-000000000000',
          status: 'reviewed',
        }),
      ),
    )

    expect(res.status).toBe(200)

    const row = await env.DB.prepare('SELECT status FROM feedback WHERE id = ?').bind(fbId).first<{ status: string }>()

    expect(row?.status).toBe('reviewed')
  })

  test('handles POST feedback-sources ignores a body-supplied projectId', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback-sources`,
      requestOptionsWithBody(
        'POST',
        authHeaders(testFixture.token, testFixture.slug),
        JSON.stringify({ name: 'X', projectId: '00000000-0000-0000-0000-000000000000' }),
      ),
    )

    expect(res.status).toBe(201)

    const { id } = await readNativeJson(res, IdResponse)
    const row = await env.DB.prepare('SELECT project_id FROM feedback_sources WHERE id = ?')
      .bind(id)
      .first<{ project_id: string }>()

    expect(row?.project_id).toBe(testFixture.projectId)
  })

  test('handles PATCH feedback-sources ignores a body-supplied projectId/sourceId', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture)
    const source = await env.DB.prepare('SELECT id FROM feedback_sources WHERE project_id = ?')
      .bind(testFixture.projectId)
      .first<{ id: string }>()
    assert.exists(source)
    const { id } = source

    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback-sources/${id}`,
      requestOptionsWithBody(
        'PATCH',
        authHeaders(testFixture.token, testFixture.slug),
        JSON.stringify({
          name: 'Renamed',
          projectId: '00000000-0000-0000-0000-000000000000',
          sourceId: '00000000-0000-0000-0000-000000000000',
        }),
      ),
    )

    expect(res.status).toBe(200)

    const row = await env.DB.prepare('SELECT name FROM feedback_sources WHERE id = ?')
      .bind(id)
      .first<{ name: string }>()

    expect(row?.name).toBe('Renamed')
  })
})

describe('covers PROJ-390: cross-project feedback source mutation is rejected', () => {
  test("handles PATCH via project B's path 404s on project A's source", async () => {
    const { roles, projB, sourceId } = await seedTwoProjectsSameWorkspace()
    const res = await fetchNativeApi(
      `http://localhost/api/projects/${projB.id}/feedback-sources/${sourceId}`,
      requestOptionsWithBody(
        'PATCH',
        authHeaders(roles.owner.token, roles.workspace.slug),
        JSON.stringify({ name: 'Hijacked' }),
      ),
    )

    expect(res.status).toBe(404)
  })

  test("rotate via project B's path 404s on project A's source", async () => {
    const { roles, projB, sourceId } = await seedTwoProjectsSameWorkspace()
    const res = await fetchNativeApi(`http://localhost/api/projects/${projB.id}/feedback-sources/${sourceId}/rotate`, {
      headers: authHeaders(roles.owner.token, roles.workspace.slug),
      method: 'POST',
    })

    expect(res.status).toBe(404)
  })

  test("revoke via project B's path 404s on project A's source", async () => {
    const { roles, projB, sourceId } = await seedTwoProjectsSameWorkspace()
    const res = await fetchNativeApi(`http://localhost/api/projects/${projB.id}/feedback-sources/${sourceId}`, {
      headers: authHeaders(roles.owner.token, roles.workspace.slug),
      method: 'DELETE',
    })

    expect(res.status).toBe(404)
  })
})

describe('covers PROJ-390: mutating a revoked feedback source', () => {
  test('handles PATCH on an already-revoked source 409s', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const id = await seedRevokedSource(testFixture)
    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback-sources/${id}`,
      requestOptionsWithBody(
        'PATCH',
        authHeaders(testFixture.token, testFixture.slug),
        JSON.stringify({ name: 'Resurrected' }),
      ),
    )

    expect(res.status).toBe(409)
  })

  test('rotate on an already-revoked source 409s', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const id = await seedRevokedSource(testFixture)
    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback-sources/${id}/rotate`,
      {
        headers: authHeaders(testFixture.token, testFixture.slug),
        method: 'POST',
      },
    )

    expect(res.status).toBe(409)
  })

  test('revoke on an already-revoked source stays idempotent (200)', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const id = await seedRevokedSource(testFixture)
    const res = await fetchNativeApi(`http://localhost/api/projects/${testFixture.projectId}/feedback-sources/${id}`, {
      headers: authHeaders(testFixture.token, testFixture.slug),
      method: 'DELETE',
    })

    expect(res.status).toBe(200)
  })
})
