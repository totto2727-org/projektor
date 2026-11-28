import { Schema, Iterable } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedIssue, seedProjectFixture } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'

const mintSource = async function mintSource(
  fixture: Readonly<{ projectId: string; token: string; slug: string }>,
): Promise<void> {
  await fetchNativeApi(
    `http://localhost/api/projects/${fixture.projectId}/feedback-sources`,
    requestOptionsWithBody('POST', authHeaders(fixture.token, fixture.slug), JSON.stringify({ name: 'Widget' })),
  )
}

const seedFeedbackRow = async function seedFeedbackRow(
  sourceId: string,
  { workspaceId, projectId }: Readonly<{ workspaceId: string; projectId: string }>,
  opts: Readonly<{
    rating?: number
    ratingScale?: string
    body?: string
    submitterLabel?: string
    status?: string
    linkedIssueId?: string
  }> = {},
): Promise<string> {
  const id = await runTestEffect(fixtureUuid)
  await env.DB.prepare(
    `INSERT INTO feedback
       (id, source_id, workspace_id, project_id, rating, rating_scale, body, submitter_label,
        status, linked_issue_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      sourceId,
      workspaceId,
      projectId,
      // oxlint-disable-next-line unicorn/no-null -- D1 binds an absent rating as SQL NULL.
      opts.rating ?? null,
      // oxlint-disable-next-line unicorn/no-null -- D1 binds an absent ratingScale as SQL NULL.
      opts.ratingScale ?? null,
      // oxlint-disable-next-line unicorn/no-null -- D1 binds an absent body as SQL NULL.
      opts.body ?? null,
      // oxlint-disable-next-line unicorn/no-null -- D1 binds an absent submitterLabel as SQL NULL.
      opts.submitterLabel ?? null,
      opts.status ?? 'new',
      // oxlint-disable-next-line unicorn/no-null -- D1 binds an absent linkedIssueId as SQL NULL.
      opts.linkedIssueId ?? null,
      100,
    )
    .run()
  return id
}

const firstSourceId = async function firstSourceId(projectId: string): Promise<string> {
  const row = await env.DB.prepare('SELECT id FROM feedback_sources WHERE project_id = ?')
    .bind(projectId)
    .first<{ id: string }>()
  assert.exists(row)
  return row.id
}

describe('handles POST /api/projects/:id/feedback/bulk-mark-reviewed', () => {
  test('marks all selected rows reviewed regardless of starting status', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture)
    const src = await firstSourceId(testFixture.projectId)
    const id1 = await seedFeedbackRow(src, testFixture, { status: 'new' })
    const id2 = await seedFeedbackRow(src, testFixture, { status: 'actioned' })

    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback/bulk-mark-reviewed`,
      requestOptionsWithBody(
        'POST',
        authHeaders(testFixture.token, testFixture.slug),
        JSON.stringify({ feedbackIds: [id1, id2] }),
      ),
    )
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toStrictEqual({ updated: 2 })

    const rows = await env.DB.prepare('SELECT status FROM feedback WHERE id IN (?, ?)')
      .bind(id1, id2)
      .all<{ status: string }>()
    expect(rows.results.every((result) => result.status === 'reviewed')).toBe(true)
  })

  test('ignores feedbackIds from another project', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const other = await seedProjectFixture({ role: 'owner' })
    await mintSource(other)
    const otherSrc = await firstSourceId(other.projectId)
    const foreignId = await seedFeedbackRow(otherSrc, other)

    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback/bulk-mark-reviewed`,
      requestOptionsWithBody(
        'POST',
        authHeaders(testFixture.token, testFixture.slug),
        JSON.stringify({ feedbackIds: [foreignId] }),
      ),
    )
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toStrictEqual({ updated: 0 })

    const row = await env.DB.prepare('SELECT status FROM feedback WHERE id = ?')
      .bind(foreignId)
      .first<{ status: string }>()
    assert.exists(row)
    expect(row.status).toBe('new')
  })

  test('403s for a viewer', async () => {
    const testFixture = await seedProjectFixture({ role: 'viewer' })
    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback/bulk-mark-reviewed`,
      requestOptionsWithBody(
        'POST',
        authHeaders(testFixture.token, testFixture.slug),
        JSON.stringify({ feedbackIds: ['nonexistent'] }),
      ),
    )
    expect(res.status).toBe(403)
  })
})

describe('handles POST /api/projects/:id/feedback/bulk-convert-to-issue', () => {
  test('creates one combined issue and links all selected rows', async () => {
    expect.hasAssertions()
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture)
    const src = await firstSourceId(testFixture.projectId)
    const id1 = await seedFeedbackRow(src, testFixture, {
      body: 'Love it',
      rating: 1,
      ratingScale: 'thumbs',
      submitterLabel: 'a@b.com',
    })
    const id2 = await seedFeedbackRow(src, testFixture, {
      rating: -1,
      ratingScale: 'thumbs',
    })

    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback/bulk-convert-to-issue`,
      requestOptionsWithBody(
        'POST',
        authHeaders(testFixture.token, testFixture.slug),
        JSON.stringify({ feedbackIds: [id1, id2] }),
      ),
    )
    expect(res.status).toBe(201)
    const created = await readNativeJson(res, Schema.Struct({ convertedCount: Schema.Number, id: Schema.String }))
    expect(created.convertedCount).toBe(2)

    const rows = await env.DB.prepare('SELECT linked_issue_id, status FROM feedback WHERE id IN (?, ?)')
      .bind(id1, id2)
      .all<{ linked_issue_id: string; status: string }>()
    expect(rows.results).toHaveLength(2)
    Iterable.forEach(rows.results, (row) => {
      expect(row).toMatchObject({ linked_issue_id: created.id, status: 'actioned' })
    })

    const issue = await env.DB.prepare('SELECT title, body FROM issues WHERE id = ?')
      .bind(created.id)
      .first<{ title: string; body: string }>()
    assert.exists(issue)
    expect(issue.title).toBe('2 feedback items')
    Iterable.forEach(['Love it', 'a@b.com'], (part) => {
      expect(issue.body).toContain(part)
    })
  })
})

describe('bulk conversion rejection', () => {
  test('rejects the whole batch (creates no issue, mutates nothing) if any row is already converted', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture)
    const src = await firstSourceId(testFixture.projectId)
    const freshId = await seedFeedbackRow(src, testFixture)
    const existingIssue = await seedIssue(testFixture.workspaceId, testFixture.projectId, testFixture.userId)
    const convertedId = await seedFeedbackRow(src, testFixture, {
      linkedIssueId: existingIssue.id,
      status: 'actioned',
    })

    const issueCountBefore = await env.DB.prepare('SELECT COUNT(*) as count FROM issues WHERE project_id = ?')
      .bind(testFixture.projectId)
      .first<{ count: number }>()

    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback/bulk-convert-to-issue`,
      requestOptionsWithBody(
        'POST',
        authHeaders(testFixture.token, testFixture.slug),
        JSON.stringify({ feedbackIds: [freshId, convertedId] }),
      ),
    )
    expect(res.status).toBe(409)

    const fresh = await env.DB.prepare('SELECT linked_issue_id, status FROM feedback WHERE id = ?')
      .bind(freshId)
      .first<{ linked_issue_id: string | null; status: string }>()
    assert.exists(fresh)
    expect(fresh.linked_issue_id).toBeNull()
    expect(fresh.status).toBe('new')

    const issueCountAfter = await env.DB.prepare('SELECT COUNT(*) as count FROM issues WHERE project_id = ?')
      .bind(testFixture.projectId)
      .first<{ count: number }>()
    assert.exists(issueCountAfter)
    assert.exists(issueCountBefore)
    expect(issueCountAfter.count).toBe(issueCountBefore.count)
  })

  test("404s if a feedbackId doesn't belong to the project", async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture)
    const src = await firstSourceId(testFixture.projectId)
    const id1 = await seedFeedbackRow(src, testFixture)

    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback/bulk-convert-to-issue`,
      requestOptionsWithBody(
        'POST',
        authHeaders(testFixture.token, testFixture.slug),
        JSON.stringify({ feedbackIds: [id1, 'nonexistent-id'] }),
      ),
    )
    expect(res.status).toBe(404)
  })

  test('403s for a viewer', async () => {
    const testFixture = await seedProjectFixture({ role: 'viewer' })
    const res = await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback/bulk-convert-to-issue`,
      requestOptionsWithBody(
        'POST',
        authHeaders(testFixture.token, testFixture.slug),
        JSON.stringify({ feedbackIds: ['nonexistent'] }),
      ),
    )
    expect(res.status).toBe(403)
  })
})
