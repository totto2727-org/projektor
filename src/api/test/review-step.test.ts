import { assert, beforeEach, describe, expect, test } from '@effect/vitest'

import m0061 from '#migrations/0061_task_status_review_step.sql?raw'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedAgentLease, seedIssue, seedProjectFixture, seedTaskStatus } from './helpers.ts'
import { stringifyOrderedFields, fetchNativeApi } from './native-fetch.ts'
import { IdResponse, readNativeJson } from './response-json.ts'

interface ReviewStepTestContext {
  projectFixture: Awaited<ReturnType<typeof seedProjectFixture>>
}

type ReviewRequestAuth = Pick<ReviewStepTestContext['projectFixture'], 'slug' | 'token'>

const patch = async function patch(
  { slug, token }: ReviewRequestAuth,
  id: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return fetchNativeApi(`http://localhost/api/issues/${id}`, {
    body: JSON.stringify(body),
    headers: authHeaders(token, slug),
    method: 'PATCH',
  })
}

const reviewState = async function reviewState(
  id: string,
): Promise<{ in_review_at?: number | null; review_bounce_count?: number; gateRejections: number }> {
  const row = await env.DB.prepare('SELECT in_review_at, review_bounce_count FROM issues WHERE id = ?')
    .bind(id)
    .first<{ in_review_at: number | null; review_bounce_count: number }>()
  const rejections = await env.DB.prepare('SELECT COUNT(*) AS n FROM issue_gate_rejections WHERE issue_id = ?')
    .bind(id)
    .first<{ n: number }>()
  return { ...row, gateRejections: rejections?.n ?? 0 }
}

// PROJ-749: a status is a review step because the workspace flagged it
// (task_statuses.is_review_step), not because its key contains "review".
describe('covers PROJ-749: review steps are explicit, not inferred from the status key', () => {
  beforeEach<ReviewStepTestContext>(async (context) => {
    context.projectFixture = await seedProjectFixture({ role: 'owner' })
  })

  test<ReviewStepTestContext>('a "Contract Review" status that is not a review step is not gated and not counted', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Contract' })
    await seedAgentLease(workspaceId, issue.id)
    const contract = await seedTaskStatus(workspaceId, {
      category: 'in_progress',
      key: 'contract_review',
      name: 'Contract Review',
    })

    // No completion report needed: it isn't a review step.
    const result = await patch({ slug, token }, issue.id, { statusId: contract.id })

    expect(result.status).toBe(200)

    // Leaving it for in_progress is not a review bounce / gate rejection.
    const resolvedValue = await patch({ slug, token }, issue.id, { status: 'in_progress' })

    expect(resolvedValue.status).toBe(200)

    const { in_review_at, ...counts } = await reviewState(issue.id)

    expect(in_review_at).toBeNull()
    expect(counts).toStrictEqual({
      gateRejections: 0,
      review_bounce_count: 0,
    })
  })

  test<ReviewStepTestContext>('a custom status flagged as a review step is gated, stamped and counted', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Peer' })
    await seedAgentLease(workspaceId, issue.id)
    const peer = await seedTaskStatus(workspaceId, {
      category: 'in_progress',
      isReviewStep: true,
      key: 'peer_review',
      name: 'Peer Review',
    })

    await expect(patch({ slug, token }, issue.id, { statusId: peer.id })).resolves.toHaveProperty('status', 400)
    await expect(
      patch({ slug, token }, issue.id, { statusId: peer.id, completionReport: { summary: 's', verification: 'v' } }),
    ).resolves.toHaveProperty('status', 200)
    await expect(patch({ slug, token }, issue.id, { status: 'in_progress' })).resolves.toHaveProperty('status', 200)

    const state = await reviewState(issue.id)

    expect(state.in_review_at).not.toBeNull()
    expect(state).toMatchObject({ review_bounce_count: 1, gateRejections: 1 })
  })

  test<ReviewStepTestContext>('create/update_task_status set and clear the flag (REST)', async ({
    projectFixture: { slug, token },
  }) => {
    const created = await fetchNativeApi('http://localhost/api/task-statuses', {
      body: stringifyOrderedFields([
        ['key', 'design_review'],
        ['name', 'Design Review'],
        ['category', 'in_progress'],
        ['isReviewStep', true],
      ]),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(created.status).toBe(201)

    const { id } = await readNativeJson(created, IdResponse)
    const flag = async (): Promise<undefined | number> => {
      const status = await env.DB.prepare('SELECT is_review_step AS f FROM task_statuses WHERE id = ?')
        .bind(id)
        .first<{ f: number }>()
      return status?.f
    }

    await expect(flag()).resolves.toBe(1)

    const updated = await fetchNativeApi(`http://localhost/api/task-statuses/${id}`, {
      body: JSON.stringify({ isReviewStep: false }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })

    expect(updated.status).toBe(200)
    await expect(flag()).resolves.toBe(0)
  })
})

describe("covers PROJ-749: migration 0061 backfill preserves today's behaviour", () => {
  test("flags every existing status whose key contains 'review', and nothing else", async () => {
    const id = await runTestEffect(fixtureUuid)
    const ws = `ws-${id.slice(0, 8)}`
    await env.DB.prepare('INSERT INTO workspaces (id, slug, name, created_at) VALUES (?, ?, ?, 0)')
      .bind(ws, ws, ws)
      .run()
    const keys = ['in_review', 'code_review', 'contract_review', 'todo', 'done']
    await runInOrder(keys, async (key): Promise<void> => {
      await env.DB.prepare(
        "INSERT INTO task_statuses (id, workspace_id, key, name, category, position, is_default, is_review_step) VALUES (?, ?, ?, ?, 'todo', 0, 0, 0)",
      )
        .bind(await runTestEffect(fixtureUuid), ws, key, key)
        .run()
    })
    const backfill = m0061
      .replaceAll(/--[^\n]*/gu, '')
      .split(';')
      .map((statement) => statement.trim())
      .find((statement) => statement.startsWith('UPDATE'))
    assert.isDefined(backfill)
    await env.DB.prepare(backfill).run()

    const rows = await env.DB.prepare(
      'SELECT key, is_review_step AS f FROM task_statuses WHERE workspace_id = ? ORDER BY key',
    )
      .bind(ws)
      .all<{ key: string; f: number }>()

    expect(Object.fromEntries(rows.results.map((result) => [result.key, result.f]))).toStrictEqual({
      code_review: 1,
      contract_review: 1,
      done: 0,
      in_review: 1,
      todo: 0,
    })
  })
})
