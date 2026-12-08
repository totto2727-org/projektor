import { describe, expect, test, assert } from '@effect/vitest'
import { Predicate, Schema, Iterable } from 'effect'

import { env } from '#api/test/fixture-api.ts'
import { seedIssue, seedFixture } from '#api/test/helpers.ts'
import { seedTestData, callMcpTool, rankedIssues, rankedDetails } from '#api/test/mcp/endpoint-fixture.ts'
import { IssueTitlesResponse, parseNativeMcpText, readNativeMcpResultText } from '#api/test/response-json.ts'
import { runIndexedInOrder } from '#tests/run-effect.ts'

import { seedPrioritizedMcpFixture, seedScenarioFixture, reviewFieldsOf } from './scenario-fixture.ts'

const flowTimestampsOf = async function flowTimestampsOf(
  id: string,
): Promise<{ ready_at: number | null; claimed_at: number | null; done_at: number | null }> {
  const row = await env.DB.prepare('SELECT ready_at, claimed_at, done_at FROM issues WHERE id = ?')
    .bind(id)
    .first<{ ready_at: number | null; claimed_at: number | null; done_at: number | null }>()
  assert.exists(row)
  return row
}

describe('get_prioritized_issues MCP tool', () => {
  test('returns [] (not 500) when no open issues exist', async () => {
    const { callPrioritized } = await seedPrioritizedMcpFixture()
    const body = await callPrioritized({ includeNotReady: true })

    expect(body.error).toBeUndefined()

    const data = parseNativeMcpText(
      readNativeMcpResultText(body.result),
      Schema.Struct({ issues: Schema.Array(Schema.Unknown).pipe(Schema.mutable) }),
    )

    expect(Array.isArray(data.issues)).toBe(true)
    expect(data.issues).toHaveLength(0)
  })

  test('returns non-empty array with _score fields when open issues exist', async () => {
    expect.hasAssertions()

    const { callPrioritized, projectId, userId, workspaceId } = await seedPrioritizedMcpFixture()
    await seedIssue(workspaceId, projectId, userId, { priority: 'high', title: 'High prio' })
    await seedIssue(workspaceId, projectId, userId, { priority: 'low', title: 'Low prio' })

    const body = await callPrioritized({ includeNotReady: true })

    expect(body.error).toBeUndefined()

    const scoreBreakdown = Schema.Struct({
      centrality: Schema.Number,
      priority: Schema.Number,
      story_points: Schema.Number,
    })
    const rankedIssue = Schema.Struct({ title: Schema.String, _score: Schema.Number, _score_breakdown: scoreBreakdown })
    const data = parseNativeMcpText(
      readNativeMcpResultText(body.result),
      Schema.Struct({ issues: Schema.Array(rankedIssue) }),
    )

    expect(data.issues.length).toBeGreaterThan(0)
    expect(data.issues.some((issue) => issue.title === 'High prio')).toBe(true)

    Iterable.forEach(data.issues, ({ _score: score, _score_breakdown: breakdown }) => {
      expect(score).toSatisfy(Predicate.isNumber)
      expect(breakdown).toHaveProperty('centrality')
      expect(breakdown).toHaveProperty('priority')
      expect(breakdown).toHaveProperty('story_points')
    })
  })

  test('handles more open issues than a single D1 query can bind (chunked enrichment)', async () => {
    const { callPrioritized, projectId, userId, workspaceId } = await seedPrioritizedMcpFixture()
    /* The getPrioritizedIssues operation fetches every open issue, then batch-loads links + story points
     * keyed by those ids. On real D1 (100-param cap) an un-chunked load throws once there
     * are ~100 open issues; this guards the inChunks split and that results merge across
     * chunk boundaries. (SQLite's cap is higher, so this asserts correctness, not the cap.) */
    const COUNT = 105
    await runIndexedInOrder(COUNT, async (index): Promise<void> => {
      await seedIssue(workspaceId, projectId, userId, { priority: 'medium', title: `Open ${index}` })
    })

    const body = await callPrioritized({ includeNotReady: true, limit: 100 })

    expect(body.error).toBeUndefined()

    const data = parseNativeMcpText(readNativeMcpResultText(body.result), IssueTitlesResponse)

    expect(data.issues).toHaveLength(100)
  })

  test('excludes done and cancelled issues', async () => {
    const { callPrioritized, projectId, userId, workspaceId } = await seedPrioritizedMcpFixture()
    await seedIssue(workspaceId, projectId, userId, { title: 'Open' })
    await seedIssue(workspaceId, projectId, userId, { status: 'done', title: 'Done' })
    await seedIssue(workspaceId, projectId, userId, { status: 'cancelled', title: 'Cancelled' })

    const body = await callPrioritized({ includeNotReady: true })

    expect(body.error).toBeUndefined()

    const data = parseNativeMcpText(readNativeMcpResultText(body.result), IssueTitlesResponse)
    const titles = data.issues.map((issue) => issue.title)

    expect(titles).toContain('Open')
    expect(titles).not.toContain('Done')
    expect(titles).not.toContain('Cancelled')
  })
})

describe('covers MCP endpoint', () => {
  // --- get_prioritized_issues ---

  test('get_prioritized_issues returns empty list when no open issues', async () => {
    const { headers, workspaceId } = await seedTestData()
    const res = await callMcpTool(
      workspaceId,
      { arguments: { includeNotReady: true }, name: 'get_prioritized_issues' },
      headers,
    )
    const data = parseNativeMcpText(
      res.result.content[0].text,
      Schema.Struct({ issues: Schema.Array(Schema.Unknown).pipe(Schema.mutable) }),
    )

    expect(Array.isArray(data.issues)).toBe(true)
    expect(data.issues).toHaveLength(0)
  })

  test('get_prioritized_issues returns issues with _score and _score_breakdown', async () => {
    expect.hasAssertions()

    const { headers, projectId, workspaceId } = await seedTestData()
    const { user } = await seedFixture()
    await seedIssue(workspaceId, projectId, user.id, { priority: 'high', title: 'Issue A' })
    await seedIssue(workspaceId, projectId, user.id, { priority: 'low', title: 'Issue B' })

    const res = await callMcpTool(
      workspaceId,
      { arguments: { includeNotReady: true }, name: 'get_prioritized_issues' },
      headers,
    )
    const data = parseNativeMcpText(res.result.content[0].text, rankedDetails)

    expect(data.issues.length).toBeGreaterThan(0)

    Iterable.forEach(data.issues, ({ _score: score, _score_breakdown: breakdown }) => {
      expect(score).toSatisfy(Predicate.isNumber)
      expect(breakdown).toHaveProperty('centrality')
      expect(breakdown).toHaveProperty('priority')
      expect(breakdown).toHaveProperty('story_points')
    })
  })

  test('get_prioritized_issues ranks high-priority issues above low-priority', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const { user } = await seedFixture()
    await seedIssue(workspaceId, projectId, user.id, { priority: 'urgent', title: 'Urgent' })
    await seedIssue(workspaceId, projectId, user.id, { priority: 'none', title: 'None' })

    const res = await callMcpTool(
      workspaceId,
      { arguments: { includeNotReady: true }, name: 'get_prioritized_issues' },
      headers,
    )
    const data = parseNativeMcpText(res.result.content[0].text, rankedIssues)
    const titles = data.issues.map((issue) => issue.title)

    expect(titles.indexOf('Urgent')).toBeLessThan(titles.indexOf('None'))
  })

  test('get_prioritized_issues excludes done and cancelled issues', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const { user } = await seedFixture()
    await seedIssue(workspaceId, projectId, user.id, { priority: 'high', title: 'Open' })
    await seedIssue(workspaceId, projectId, user.id, {
      priority: 'urgent',
      status: 'done',
      title: 'Done',
    })
    await seedIssue(workspaceId, projectId, user.id, {
      priority: 'urgent',
      status: 'cancelled',
      title: 'Cancelled',
    })

    const res = await callMcpTool(
      workspaceId,
      { arguments: { includeNotReady: true }, name: 'get_prioritized_issues' },
      headers,
    )
    const data = parseNativeMcpText(res.result.content[0].text, IssueTitlesResponse)
    const titles = data.issues.map((issue) => issue.title)

    expect(titles).toContain('Open')
    expect(titles).not.toContain('Done')
    expect(titles).not.toContain('Cancelled')
  })
})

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
})

describe('issues API (continued)', () => {
  // ─── PROJ-252: flow timestamps (ready_at/claimed_at/done_at) ──────────────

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
