import { Predicate } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { seedIssue } from '#api/test/helpers.ts'

import { seedScenarioFixture, reviewFieldsOf } from './scenario-fixture.ts'

const flowTimestampsOf = async function flowTimestampsOf(
  id: string,
): Promise<{ ready_at: number | null; claimed_at: number | null; done_at: number | null }> {
  const row = await env.DB.prepare('SELECT ready_at, claimed_at, done_at FROM issues WHERE id = ?')
    .bind(id)
    .first<{ ready_at: number | null; claimed_at: number | null; done_at: number | null }>()
  assert.exists(row)
  return row
}

describe('issues API', () => {
  // ─── PROJ-252: flow timestamps (ready_at/claimed_at/done_at) ──────────────
  test('stamps ready_at/claimed_at/done_at once, on first entry, and never clears them', async () => {
    const { patch, projectId, userId, workspaceId } = await seedScenarioFixture()
    // 4 API requests (seed + 4 patches), under the rate-limit window.
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Flows through' })
    const { id } = issue
    await expect(flowTimestampsOf(id)).resolves.toStrictEqual({
      // oxlint-disable-next-line unicorn/no-null -- D1 returns SQL NULL until the first claim.
      claimed_at: null,
      // oxlint-disable-next-line unicorn/no-null -- D1 returns SQL NULL until the first completion.
      done_at: null,
      // oxlint-disable-next-line unicorn/no-null -- D1 returns SQL NULL until the issue first becomes ready.
      ready_at: null,
    })

    await patch(id, { status: 'todo' })
    const afterReady = await flowTimestampsOf(id)
    expect({
      hasReadyTime: Predicate.isNumber(afterReady.ready_at),
      claimed_at: afterReady.claimed_at,
      done_at: afterReady.done_at,
      // oxlint-disable-next-line unicorn/no-null -- Ready issues still have SQL NULL claim and completion timestamps.
    }).toStrictEqual({ hasReadyTime: true, claimed_at: null, done_at: null })

    await patch(id, { status: 'in_progress' })
    const afterClaimed = await flowTimestampsOf(id)
    expect({
      hasClaimTime: Predicate.isNumber(afterClaimed.claimed_at),
      ready_at: afterClaimed.ready_at,
      done_at: afterClaimed.done_at,
      // oxlint-disable-next-line unicorn/no-null -- D1 returns SQL NULL until the first completion.
    }).toStrictEqual({ ready_at: afterReady.ready_at, hasClaimTime: true, done_at: null })

    await patch(id, {
      status: 'done',
      completionReport: { summary: 'Done', verification: 'pnpm test' },
    })
    const afterDone = await flowTimestampsOf(id)
    expect(afterDone.done_at).toSatisfy(Predicate.isNumber)

    // Reopening does not clear done_at (unlike completed_at) — it's write-once history.
    await patch(id, { status: 'in_progress' })
    const afterReopen = await flowTimestampsOf(id)
    expect(afterReopen).toStrictEqual({
      ready_at: afterReady.ready_at,
      claimed_at: afterClaimed.claimed_at,
      done_at: afterDone.done_at,
    })
  })

  test('stamps ready_at even when an issue skips straight from backlog to in_progress', async () => {
    const { patch, projectId, userId, workspaceId } = await seedScenarioFixture()
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Fast-tracked' })
    await patch(issue.id, { status: 'in_progress' })
    const stamps = await flowTimestampsOf(issue.id)
    expect(stamps.ready_at).toSatisfy(Predicate.isNumber)
    expect(stamps.claimed_at).toSatisfy(Predicate.isNumber)
  })

  // ─── PROJ-328: in_review_at + review_bounce_count ──────────────
  test('stamps in_review_at once, on first entry, and counts bounces back to in_progress', async () => {
    const { patch, projectId, userId, workspaceId } = await seedScenarioFixture()
    const issue = await seedIssue(workspaceId, projectId, userId, {
      title: 'Reviewed and bounced',
    })
    const { id } = issue

    await patch(id, { status: 'in_progress' })
    // oxlint-disable-next-line unicorn/no-null -- Entering in_progress must leave the first-review timestamp SQL NULL.
    await expect(reviewFieldsOf(id)).resolves.toStrictEqual({ in_review_at: null, review_bounce_count: 0 })

    await patch(id, { status: 'in_review' })
    const afterReview = await reviewFieldsOf(id)
    expect({
      hasReviewTime: Predicate.isNumber(afterReview.in_review_at),
      review_bounce_count: afterReview.review_bounce_count,
    }).toStrictEqual({ hasReviewTime: true, review_bounce_count: 0 })

    await patch(id, { status: 'in_progress' })
    const afterBounce = await reviewFieldsOf(id)
    expect(afterBounce).toStrictEqual({ in_review_at: afterReview.in_review_at, review_bounce_count: 1 })

    await patch(id, { status: 'in_review' })
    const afterReReview = await reviewFieldsOf(id)
    // Write-once: re-entering review does not restamp in_review_at.
    expect(afterReReview).toStrictEqual({ in_review_at: afterReview.in_review_at, review_bounce_count: 1 })

    await patch(id, {
      status: 'done',
      completionReport: { summary: 'Done', verification: 'pnpm test' },
    })
    const afterDone = await reviewFieldsOf(id)
    // Going from review straight to done is not a bounce.
    expect(afterDone.review_bounce_count).toBe(1)
  })
})
