import { Effect, Iterable, Schema } from 'effect'
import { describe, expect, test, vi } from 'vite-plus/test'

import { getFlowMetrics } from '#commands/flow-metrics.ts'
/*
 * PROJ-866: bound the flow-metrics window and stop loading every project issue.
 *
 * - Schema validation rejects an excessive since/until span with a 400 before any
 *   query runs.
 * - A snapshot-style equality test on a representative fixture, captured against the
 *   pre-refactor implementation (apps/api/src/services/flow-metrics.ts as it stood
 *   before this ticket), pins the exact output shape so the bucket-algorithm rewrite
 *   in this ticket can't silently change a number.
 * - A 2,000-issue project queried over a 12-week window stays within a small, fixed
 *   number of D1 queries — proving the issue SELECT and lease lookup are now scoped to
 *   the window instead of the whole project.
 */
import { ApiResults } from '#contracts/api-results.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { createFixtureServiceContext, authHeaders, seedProjectFixture } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'

type FlowMetricsProject = Pick<Awaited<ReturnType<typeof seedProjectFixture>>, 'projectId' | 'slug' | 'token'>

const requestFlowMetrics = async function requestFlowMetrics(
  { projectId, slug, token }: FlowMetricsProject,
  query: string,
): Promise<Response> {
  return fetchNativeApi(`http://localhost/api/projects/${projectId}/flow-metrics?${query}`, {
    headers: authHeaders(token, slug),
  })
}

describe('covers PROJ-866: flow-metrics window validation', () => {
  test('400s a day-granularity window spanning more than 366 days', async () => {
    const fixture = await seedProjectFixture({ role: 'owner' })
    const now = currentEpochSeconds()
    const since = now - 400 * 86_400
    const res = await requestFlowMetrics(fixture, `since=${since}&until=${now}&granularity=day`)
    expect(res.status).toBe(400)
    const body = await readNativeJson(res, Schema.Struct({ error: Schema.Unknown }))
    expect(JSON.stringify(body)).toMatch(/366 days/u)
  })

  test('accepts a day-granularity window of exactly 366 days', async () => {
    const fixture = await seedProjectFixture({ role: 'owner' })
    const now = currentEpochSeconds()
    const since = now - 366 * 86_400
    const res = await requestFlowMetrics(fixture, `since=${since}&until=${now}&granularity=day`)
    expect(res.status).toBe(200)
  })

  test('400s a week-granularity window spanning more than 5 years', async () => {
    const fixture = await seedProjectFixture({ role: 'owner' })
    const now = currentEpochSeconds()
    const since = now - (5 * 365 * 86_400 + 86_400)
    const res = await requestFlowMetrics(fixture, `since=${since}&until=${now}&granularity=week`)
    expect(res.status).toBe(400)
    const body = await readNativeJson(res, Schema.Struct({ error: Schema.Unknown }))
    expect(JSON.stringify(body)).toMatch(/5 years/u)
  })

  test('accepts a week-granularity window of exactly 5 years', async () => {
    const fixture = await seedProjectFixture({ role: 'owner' })
    const now = currentEpochSeconds()
    const since = now - 5 * 365 * 86_400
    const res = await requestFlowMetrics(fixture, `since=${since}&until=${now}&granularity=week`)
    expect(res.status).toBe(200)
  })

  test('400s `since=0` with day granularity (the reported case) instead of computing tens of thousands of buckets', async () => {
    const fixture = await seedProjectFixture({ role: 'owner' })
    const res = await requestFlowMetrics(fixture, 'since=0&granularity=day')
    expect(res.status).toBe(400)
  })

  test('400s until < since', async () => {
    const fixture = await seedProjectFixture({ role: 'owner' })
    const now = currentEpochSeconds()
    const res = await requestFlowMetrics(fixture, `since=${now}&until=${now - 1000}`)
    expect(res.status).toBe(400)
  })

  test('does not require since/until at all — the fully-default call is unaffected', async () => {
    const fixture = await seedProjectFixture({ role: 'owner' })
    const res = await requestFlowMetrics(fixture, '')
    expect(res.status).toBe(200)
  })

  test('400s when only `since` is given and it is more than 366 days before now at day granularity', async () => {
    const fixture = await seedProjectFixture({ role: 'owner' })
    const now = currentEpochSeconds()
    const since = now - 400 * 86_400
    const res = await requestFlowMetrics(fixture, `since=${since}&granularity=day`)
    expect(res.status).toBe(400)
  })
})

const seedIssueWithStamps = async function seedIssueWithStamps(
  {
    workspaceId,
    projectId,
    userId,
  }: Pick<Awaited<ReturnType<typeof seedProjectFixture>>, 'workspaceId' | 'projectId' | 'userId'>,
  title: string,
  stamps: Readonly<{
    createdAt: number
    readyAt?: number
    claimedAt?: number
    inReviewAt?: number
    doneAt?: number
    typeKey?: string
  }>,
): Promise<string> {
  const id = await runTestEffect(fixtureUuid)
  await env.DB.prepare(
    `INSERT INTO issues (id, workspace_id, project_id, number, title, body, status, priority,
					labels, created_by_id, created_at, updated_at, ready_at, claimed_at, in_review_at, done_at)
				SELECT ?, ?, ?, COALESCE(MAX(number), 0) + 1, ?, '', 'backlog', 'none', '[]', ?, ?, ?, ?, ?, ?, ?
				FROM issues WHERE project_id = ?`,
  )
    .bind(
      id,
      workspaceId,
      projectId,
      title,
      userId,
      stamps.createdAt,
      stamps.createdAt,
      // oxlint-disable-next-line unicorn/no-null -- An issue that has not entered this stage has SQL NULL for readyAt.
      stamps.readyAt ?? null,
      // oxlint-disable-next-line unicorn/no-null -- An issue that has not entered this stage has SQL NULL for claimedAt.
      stamps.claimedAt ?? null,
      // oxlint-disable-next-line unicorn/no-null -- An issue that has not entered this stage has SQL NULL for inReviewAt.
      stamps.inReviewAt ?? null,
      // oxlint-disable-next-line unicorn/no-null -- An issue that has not entered this stage has SQL NULL for doneAt.
      stamps.doneAt ?? null,
      projectId,
    )
    .run()
  if (isNonEmptyText(stamps.typeKey)) {
    const typeId = await runTestEffect(fixtureUuid)
    await env.DB.prepare(`INSERT INTO task_types (id, workspace_id, key, name, position) VALUES (?, ?, ?, ?, 0)`)
      .bind(typeId, workspaceId, stamps.typeKey, stamps.typeKey)
      .run()
    await env.DB.prepare('UPDATE issues SET type_id = ? WHERE id = ?').bind(typeId, id).run()
  }
  return id
}

describe('covers PROJ-866: bucket-rewrite fidelity (snapshot on a representative fixture)', () => {
  /*
   * A fixture exercising every bucketed series (WIP, throughput, bug share, review
   * latency, CFD, arrival/completion) with issues at different lifecycle stages,
   * spanning a 3-week window at day granularity so bucket boundaries and edge-clamping
   * are both exercised. Captured against the pre-rewrite implementation; any future
   * change to the bucket algorithms must keep producing this exact shape.
   */
  test('produces the pinned output for a representative multi-stage fixture', async () => {
    const fixture = await seedProjectFixture({ role: 'owner' })
    const { token, slug, projectId } = fixture
    const DAY = 86_400
    const WEEK = 7 * DAY
    /*
     * A fixed past window, not one relative to "now": the output carries date labels
     * (bucketStart/date), so a now-relative fixture changed the snapshot every day.
     * The window is entirely in the past, so the service's clamping to "now" (the CFD
     * sample time) never applies, and every issue is in backlog, so agingWip is empty.
     */
    // 2026-06-01T00:00:00Z, a Monday
    const windowEnd = 1_780_272_000
    /*
     * An hour into a day, not day-aligned: wipOverTime's first sample is at that day's
     * start, before `since`, so the fixture covers the SQL lower bound being pushed
     * back to it (PROJ-866 review).
     */
    const since = windowEnd - 3 * WEEK + 3600
    const until = windowEnd

    // Still in backlog for the whole window.
    await seedIssueWithStamps(fixture, 'Backlog', { createdAt: since - DAY })
    // In progress by the end of the window.
    await seedIssueWithStamps(fixture, 'In progress', { claimedAt: since + WEEK, createdAt: since - DAY })
    // A bug completed inside the window, having gone through review.
    await seedIssueWithStamps(fixture, 'Bug done', {
      claimedAt: since + 10,
      createdAt: since - DAY,
      doneAt: since + WEEK + 100,
      inReviewAt: since + WEEK,
      readyAt: since - DAY,
      typeKey: 'bug',
    })
    // A non-bug completed just before the window's end.
    await seedIssueWithStamps(fixture, 'Feature done', {
      claimedAt: since + 20,
      createdAt: since + 5,
      doneAt: until - 10,
      readyAt: since + 5,
      typeKey: 'feature',
    })
    // Created inside the window, not yet done — an arrival with no completion.
    await seedIssueWithStamps(fixture, 'New arrival', { createdAt: until - 100 })
    // Done well before the window: in the CFD done band at every sample.
    await seedIssueWithStamps(fixture, 'Done long ago', {
      claimedAt: since - 3 * WEEK,
      createdAt: since - 4 * WEEK,
      doneAt: since - 2 * WEEK,
    })
    // Done after the first WIP sample (the day start) but before `since`: WIP there.
    await seedIssueWithStamps(fixture, 'Done just before since', {
      claimedAt: since - DAY,
      createdAt: since - WEEK,
      doneAt: since - 60,
    })

    const res = await fetchNativeApi(
      `http://localhost/api/projects/${projectId}/flow-metrics?since=${since}&until=${until}&granularity=day`,
      { headers: authHeaders(token, slug) },
    )
    expect(res.status).toBe(200)
    const metrics = await readNativeJson(res, ApiResults.apiGetFlowMetrics)

    expect(metrics).toMatchSnapshot()
  })
})

const IN_WINDOW = 2000
const seedQueryBoundIssues = async function seedQueryBoundIssues(
  {
    workspaceId,
    projectId,
    userId,
  }: Pick<Awaited<ReturnType<typeof seedProjectFixture>>, 'workspaceId' | 'projectId' | 'userId'>,
  since: number,
  week: number,
): Promise<void> {
  /*
   * Bulk-insert directly (one env.DB.batch, outside the counted section). All 2,000
   * in-window issues are done inside the window, so every one of them is in the set
   * the per-issue comment/lease lookups serve — the case that used to bind 2,000-id
   * IN-lists in 90-id chunks (23 statements per lookup). The 1,000 long-closed issues
   * finished before `since` and must stay out of the SQL result entirely.
   */
  const agentSessionId = await runTestEffect(fixtureUuid)
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO agent_sessions (id, workspace_id, issue_id, token_id, name, kind, status,
					started_at, last_heartbeat_at, ended_at)
				VALUES (?, ?, NULL, NULL, 'bulk', 'agent', 'ended', ?, ?, ?)`,
    ).bind(agentSessionId, workspaceId, since, since, since),
  ]
  const issueIds = await runTestEffect(Effect.replicateEffect(fixtureUuid, 1000 + IN_WINDOW))
  const commentIds = await runTestEffect(Effect.replicateEffect(fixtureUuid, Math.ceil(IN_WINDOW / 10)))
  const leaseIds = await runTestEffect(Effect.replicateEffect(fixtureUuid, Math.ceil(IN_WINDOW / 4)))
  const insertIssue = (
    number: number,
    { createdAt, claimedAt, doneAt }: Readonly<{ createdAt: number; claimedAt: number; doneAt: number }>,
  ): string => {
    const id = issueIds[number - 1]
    statements.push(
      env.DB.prepare(
        `INSERT INTO issues (id, workspace_id, project_id, number, title, body, status, priority,
						labels, created_by_id, created_at, updated_at, claimed_at, done_at)
					VALUES (?, ?, ?, ?, ?, '', 'done', 'none', '[]', ?, ?, ?, ?, ?)`,
      ).bind(id, workspaceId, projectId, number, `Bulk ${number}`, userId, createdAt, createdAt, claimedAt, doneAt),
    )
    return id
  }
  const longAgo = since - 20 * week
  Iterable.forEach(Iterable.range(0, 1000 - 1), (index): void => {
    insertIssue(index + 1, { createdAt: longAgo, claimedAt: longAgo + 100, doneAt: longAgo + 200 })
  })
  Iterable.forEach(Iterable.range(0, IN_WINDOW - 1), (index): void => {
    const claimedAt = since + 60 * index
    const id = insertIssue(1001 + index, { createdAt: since - 86_400, claimedAt, doneAt: claimedAt + 1000 })
    /*
     * A human comment on every 10th issue, and a lease covering half the cycle time
     * on every 4th — so the joined lookups are exercised, not just counted.
     */
    if (index % 10 === 0) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO issue_comments (id, issue_id, author_id, body, created_at, updated_at, author_kind)
						VALUES (?, ?, ?, 'c', ?, ?, 'human')`,
        ).bind(commentIds[index / 10], id, userId, claimedAt, claimedAt),
      )
    }
    if (index % 4 === 0) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO issue_leases (id, workspace_id, issue_id, agent_session_id, claimed_at, released_at, release_reason)
						VALUES (?, ?, ?, ?, ?, ?, 'released')`,
        ).bind(leaseIds[index / 4], workspaceId, id, agentSessionId, claimedAt, claimedAt + 500),
      )
    }
  })
  await env.DB.batch(statements)
}

describe('covers PROJ-866: D1 query bound at scale', () => {
  test('2,000 in-window issues (plus 1,000 long-closed): <=10 D1 queries, same numbers', async () => {
    const { workspaceId, projectId, userId } = await seedProjectFixture({ role: 'owner' })
    const WEEK = 7 * 86_400
    const now = currentEpochSeconds()
    const since = now - 12 * WEEK
    const until = now

    await seedQueryBoundIssues({ workspaceId, projectId, userId }, since, WEEK)
    const ctx = createFixtureServiceContext({
      workspaceId,
      userId,
      role: 'owner',
    })

    const prepares = vi.spyOn(env.DB, 'prepare')

    const metrics = (await getFlowMetrics(ctx, {
      projectId,
      since,
      until,
      granularity: 'week',
    })) as {
      cycleTime: { count: number }
      humanInterventions: { count: number; avg: number | null }
      autonomyRatio: { count: number; avg: number | null }
    }
    const queryCount = prepares.mock.calls.length
    vi.restoreAllMocks()

    expect(queryCount).toBeLessThanOrEqual(10)
    expect(metrics).toMatchObject({
      cycleTime: { count: IN_WINDOW },
      humanInterventions: { count: IN_WINDOW },
      autonomyRatio: { count: IN_WINDOW },
    })
    expect(metrics.humanInterventions.avg).toBeCloseTo(0.1)
    expect(metrics.autonomyRatio.avg).toBeCloseTo(0.125)
  })
})

describe('covers PROJ-866 review: window defaults and aging WIP', () => {
  test("accepts an until-only window in the past (the service's own default since applies)", async () => {
    const fixture = await seedProjectFixture({ role: 'owner' })
    const now = currentEpochSeconds()
    const res = await requestFlowMetrics(fixture, `until=${now - 90 * 86_400}&granularity=day`)
    expect(res.status).toBe(200)
  })

  test("caps an until-only window by its span from the service's default since, not from now", async () => {
    const fixture = await seedProjectFixture({ role: 'owner' })
    /*
     * 340 days ahead is under 366 days from now, but over 366 days from the default
     * bucket start (the Monday 5 weeks before this week's), which is what the service
     * would actually bucket from.
     */
    const now = currentEpochSeconds()
    const res = await requestFlowMetrics(fixture, `until=${now + 340 * 86_400}&granularity=day`)
    expect(res.status).toBe(400)
  })

  test('agingWip keeps currently open issues outside the window without changing the windowed series', async () => {
    expect.hasAssertions()
    const fixture = await seedProjectFixture({ role: 'owner' })
    const { workspaceId, projectId, userId } = fixture
    const DAY = 86_400
    const now = currentEpochSeconds()
    const since = now - 60 * DAY
    const until = now - 20 * DAY
    const insert = async (
      title: string,
      stamps: Readonly<{ createdAt: number; claimedAt: number; doneAt: number | null }>,
    ): Promise<string> => {
      const id = await runTestEffect(fixtureUuid)
      await env.DB.prepare(
        `INSERT INTO issues (id, workspace_id, project_id, number, title, body, status, priority,
					labels, created_by_id, created_at, updated_at, claimed_at, done_at)
				SELECT ?, ?, ?, COALESCE(MAX(number), 0) + 1, ?, '', 'in_progress', 'none', '[]', ?, ?, ?, ?, ?
				FROM issues WHERE project_id = ?`,
      )
        .bind(
          id,
          workspaceId,
          projectId,
          title,
          userId,
          stamps.createdAt,
          stamps.createdAt,
          stamps.claimedAt,
          stamps.doneAt,
          projectId,
        )
        .run()
      return id
    }
    // Created after the (past) `until`, still open now.
    const newer = await insert('Created after until', {
      claimedAt: now - 9 * DAY,
      createdAt: now - 10 * DAY,
      // oxlint-disable-next-line unicorn/no-null -- This open issue has no completion timestamp in D1.
      doneAt: null,
    })
    // Reopened: its write-once done_at predates `since`, but it's in progress now.
    const reopened = await insert('Reopened', {
      claimedAt: now - 95 * DAY,
      createdAt: now - 100 * DAY,
      doneAt: now - 90 * DAY,
    })

    const res = await requestFlowMetrics(fixture, `since=${since}&until=${until}&granularity=week`)
    expect(res.status).toBe(200)
    const metrics = await readNativeJson(res, ApiResults.apiGetFlowMetrics)
    expect(metrics.agingWip.map((issue) => issue.id).toSorted()).toStrictEqual([newer, reopened].toSorted())
    /*
     * Neither issue was active in the window: no WIP, arrivals or completions there,
     * and the reopened one sits in the CFD done band (done before since) only.
     */
    expect(metrics.wipOverTime.every((bucket) => bucket.count === 0)).toBe(true)
    expect(metrics.arrivalVsCompletionOverTime.length).toBeGreaterThan(0)
    Iterable.forEach(metrics.arrivalVsCompletionOverTime, (bucket) => {
      expect(bucket).toMatchObject({ created: 0, completed: 0 })
    })
    expect(metrics.cfdOverTime.length).toBeGreaterThan(0)
    Iterable.forEach(metrics.cfdOverTime, (bucket) => {
      expect(bucket).toMatchObject({ done: 1, inProgress: 0 })
    })
  })
})
