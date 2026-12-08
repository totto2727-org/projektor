import { describe, test, expect, assert } from '@effect/vitest'
import { Iterable } from 'effect'

import { ApiResults } from '#contracts/api-results.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { updateFlowTimestamps, updateReviewFields, seedFlowMetricsFixture } from './flow-metrics-test-fixture.ts'
import { seedIssue, authHeaders, seedTaskType } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'

const seedCfdStages = async function seedCfdStages(
  { workspaceId, projectId, userId }: { workspaceId: string; projectId: string; userId: string },
  { since, until }: { since: number; until: number },
): Promise<void> {
  const DAY = 86_400
  const WEEK = 7 * DAY
  // Sits in backlog/todo for the whole window.
  await seedIssue(workspaceId, projectId, userId, {
    createdAt: since - DAY - 100,
    title: 'Backlog',
  })

  // Claimed mid-window, never reaches review or done — in_progress by the end.
  const inProgressIssue = await seedIssue(workspaceId, projectId, userId, {
    createdAt: since - DAY - 100,
    title: 'In progress',
  })
  await updateFlowTimestamps(inProgressIssue.id, { claimedAt: since + WEEK })

  // Reaches review a week before `until` and finishes right at `until`.
  const doneIssue = await seedIssue(workspaceId, projectId, userId, {
    createdAt: since - DAY - 100,
    title: 'Done',
  })
  await updateFlowTimestamps(doneIssue.id, {
    claimedAt: since + 10,
    doneAt: until,
  })
  await updateReviewFields(doneIssue.id, { inReviewAt: until - WEEK })
}

const scenarios: [title: string, run: () => Promise<void>][] = [
  // PROJ-329: cumulative flow diagram + time-in-state breakdown.
  [
    'buckets CFD bands correctly for seeded transitions, never negative, done monotonic',
    async (): Promise<void> => {
      expect.hasAssertions()

      const { projectId, slug, token, userId, workspaceId } = await seedFlowMetricsFixture()
      const DAY = 86_400
      const WEEK = 7 * DAY
      const now = currentEpochSeconds()
      /*
       * Day-align since/until so the bucket loop (which starts at a day boundary and
       * steps by exactly one day) lands its first/last samples exactly on since/until,
       * regardless of what time of day the suite runs.
       */
      const todayStart = now - (now % DAY)
      const since = todayStart - 2 * WEEK
      const until = todayStart

      await seedCfdStages({ workspaceId, projectId, userId }, { since, until })
      const res = await fetchNativeApi(
        `http://localhost/api/projects/${projectId}/flow-metrics?since=${since}&until=${until}&granularity=day`,
        { headers: authHeaders(token, slug) },
      )

      expect(res.status).toBe(200)

      const metrics = await readNativeJson(res, ApiResults.apiGetFlowMetrics)

      expect(metrics.cfdOverTime.length).toBeGreaterThan(0)

      Iterable.forEach(metrics.cfdOverTime, (bucket) => {
        expect(Math.min(bucket.backlogTodo, bucket.inProgress, bucket.inReview, bucket.done)).toBeGreaterThanOrEqual(0)
      })

      // Done is cumulative — never decreases bucket over bucket.
      Iterable.forEach(Iterable.drop(metrics.cfdOverTime, 1), (bucket, index): void => {
        expect(bucket.done).toBeGreaterThanOrEqual(metrics.cfdOverTime[index].done)
      })

      /*
       * PROJ-377: buckets are now sampled at their *end* (clamped to until/now), not
       * their start — the "Done" issue's claimedAt (since + 10s) already falls before
       * the first bucket's end, so it reads as in_progress rather than backlog/todo.
       */
      const [firstBucket] = metrics.cfdOverTime

      expect(firstBucket).toMatchObject({ backlogTodo: 2, inProgress: 1, inReview: 0, done: 0 })

      const lastBucket = metrics.cfdOverTime.at(-1)
      assert.isDefined(lastBucket)

      expect(lastBucket).toMatchObject({ backlogTodo: 1, inProgress: 1, done: 1 })
    },
  ],

  /*
   * PROJ-377: the current (still-partial) bucket must reflect state as of "now", not
   * as of the bucket's start — previously an issue created and completed entirely
   * within the current week's bucket read as all-zero because the sample instant (the
   * bucket's start) predated the activity.
   */
  [
    'reflects a same-bucket create+complete burst in the current (partial) bucket',
    async (): Promise<void> => {
      const { projectId, slug, stampFlowTimestamps, token, userId, workspaceId } = await seedFlowMetricsFixture()
      const now = currentEpochSeconds()

      const burstIssue = await seedIssue(workspaceId, projectId, userId, {
        createdAt: now - 100,
        title: 'Created and finished this week',
      })
      await stampFlowTimestamps(burstIssue.id, {
        claimedAt: now - 60,
        doneAt: now - 10,
        readyAt: now - 90,
      })

      const res = await fetchNativeApi(`http://localhost/api/projects/${projectId}/flow-metrics?granularity=week`, {
        headers: authHeaders(token, slug),
      })

      expect(res.status).toBe(200)

      const metrics = await readNativeJson(res, ApiResults.apiGetFlowMetrics)

      const currentBucket = metrics.cfdOverTime.at(-1)
      assert.isDefined(currentBucket)

      expect(currentBucket.done).toBe(1)
    },
  ],

  [
    'computes time in progress (claimed -> next stage) for issues completing in the window',
    async (): Promise<void> => {
      const { getFlowMetrics, projectId, stampFlowTimestamps, stampReviewFields, userId, workspaceId } =
        await seedFlowMetricsFixture()
      const now = currentEpochSeconds()
      const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Progressed' })
      await stampFlowTimestamps(issue.id, { claimedAt: now - 400, doneAt: now, readyAt: now - 500 })
      await stampReviewFields(issue.id, { inReviewAt: now - 100 })

      const metrics = await getFlowMetrics()

      expect(metrics.timeInProgress.count).toBe(1)
      // Claimed -400 -> in_review -100
      expect(metrics.timeInProgress.avg).toBeCloseTo(300, 0)
    },
  ],

  // PROJ-330: arrival vs completion, flow efficiency, aging-WIP scatter.
  [
    'buckets arrival vs completion, reporting net = created - completed',
    async (): Promise<void> => {
      const { projectId, slug, stampFlowTimestamps, token, userId, workspaceId } = await seedFlowMetricsFixture()
      const WEEK = 7 * 86_400
      const now = currentEpochSeconds()
      const since = now - 2 * WEEK
      const until = now

      // Created this window, not yet done: counts as an arrival, not a completion.
      await seedIssue(workspaceId, projectId, userId, { createdAt: now - 100, title: 'New arrival' })

      // Created before the window, completed inside it: counts as a completion only.
      const completedIssue = await seedIssue(workspaceId, projectId, userId, {
        createdAt: now - 10 * WEEK,
        title: 'Completed',
      })
      await stampFlowTimestamps(completedIssue.id, {
        claimedAt: now - 200,
        doneAt: now - 50,
        readyAt: now - 300,
      })

      const res = await fetchNativeApi(
        `http://localhost/api/projects/${projectId}/flow-metrics?since=${since}&until=${until}`,
        { headers: authHeaders(token, slug) },
      )

      expect(res.status).toBe(200)

      const metrics = await readNativeJson(res, ApiResults.apiGetFlowMetrics)

      const totalCreated = metrics.arrivalVsCompletionOverTime.reduce((sum, bucket) => sum + bucket.created, 0)
      const totalCompleted = metrics.arrivalVsCompletionOverTime.reduce((sum, bucket) => sum + bucket.completed, 0)

      expect(totalCreated).toBe(1)
      expect(totalCompleted).toBe(1)

      Iterable.forEach(metrics.arrivalVsCompletionOverTime, (bucket) => {
        expect(bucket.net).toBe(bucket.created - bucket.completed)
      })
    },
  ],

  [
    'computes flow efficiency as lease-held time over lead time, distinct from autonomy ratio',
    async (): Promise<void> => {
      const { getFlowMetrics, projectId, stampFlowTimestamps, stampLease, userId, workspaceId } =
        await seedFlowMetricsFixture()
      const now = currentEpochSeconds()
      const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Queued then leased' })
      // Ready -500, claimed -300 (200s queued before claim), done now: lead time 500, cycle time 300.
      await stampFlowTimestamps(issue.id, { claimedAt: now - 300, doneAt: now, readyAt: now - 500 })
      // 150s held
      await stampLease(await runTestEffect(fixtureUuid), issue.id, { claimedAt: now - 300, releasedAt: now - 150 })

      const metrics = await getFlowMetrics()

      expect(metrics.flowEfficiency.count).toBe(1)
      // Held / lead time
      expect(metrics.flowEfficiency.avg).toBeCloseTo(150 / 500, 1)
      // Held / cycle time
      expect(metrics.autonomyRatio.avg).toBeCloseTo(150 / 300, 1)

      assert.exists(metrics.autonomyRatio.avg)

      expect(metrics.flowEfficiency.avg).toBeLessThan(metrics.autonomyRatio.avg)
    },
  ],

  [
    'includes an old still-open issue in the aging-WIP scatter',
    async (): Promise<void> => {
      const { getFlowMetrics, projectId, stampFlowTimestamps, userId, workspaceId } = await seedFlowMetricsFixture()
      const DAY = 86_400
      const now = currentEpochSeconds()

      const oldInProgress = await seedIssue(workspaceId, projectId, userId, {
        createdAt: now - 30 * DAY,
        status: 'in_progress',
        title: 'Stuck in progress',
      })
      await stampFlowTimestamps(oldInProgress.id, { claimedAt: now - 20 * DAY })

      const inReview = await seedIssue(workspaceId, projectId, userId, {
        createdAt: now - 5 * DAY,
        status: 'in_review',
        title: 'In review',
      })
      await stampFlowTimestamps(inReview.id, { claimedAt: now - 2 * DAY })

      // Backlog issue must not appear in the scatter (not currently in progress/review).
      await seedIssue(workspaceId, projectId, userId, { title: 'Still backlog' })

      const metrics = await getFlowMetrics()

      expect(metrics.agingWip).toHaveLength(2)

      const stuck = metrics.agingWip.find((issue) => issue.id === oldInProgress.id)

      expect(stuck).toBeDefined()
      expect(stuck?.status).toBe('in_progress')
      expect(stuck?.ageSeconds).toBeCloseTo(20 * DAY, -2)

      const reviewing = metrics.agingWip.find((issue) => issue.id === inReview.id)

      expect(reviewing?.status).toBe('in_review')
    },
  ],

  // PROJ-331: throughput by task type — bug-share % trend, untyped grouped in (not dropped).
  [
    'computes bug share per bucket, counting untyped issues toward total but not bugCount',
    async (): Promise<void> => {
      const { projectId, slug, stampFlowTimestamps, token, userId, workspaceId } = await seedFlowMetricsFixture()
      const DAY = 86_400
      const now = currentEpochSeconds()
      const bugType = await seedTaskType(workspaceId, { key: 'bug', name: 'Bug' })
      const taskType = await seedTaskType(workspaceId, { key: 'task', name: 'Task' })

      const completeIssue = async (title: string, doneAt: number, typeId?: string): Promise<void> => {
        const issue = await seedIssue(workspaceId, projectId, userId, { createdAt: doneAt, title, typeId })
        await stampFlowTimestamps(issue.id, { doneAt })
      }
      await completeIssue('Bug 1', now - 10 * DAY, bugType.id)
      await completeIssue('Task 1', now - 10 * DAY, taskType.id)
      await completeIssue('Bug 2', now, bugType.id)
      await completeIssue('Untyped', now)
      const res = await fetchNativeApi(
        `http://localhost/api/projects/${projectId}/flow-metrics?since=${now - 21 * DAY}&until=${now}&granularity=week`,
        { headers: authHeaders(token, slug) },
      )

      expect(res.status).toBe(200)

      const metrics = await readNativeJson(res, ApiResults.apiGetFlowMetrics)

      const nonEmptyBuckets = metrics.bugShareOverTime.filter((bucket) => bucket.total > 0)

      expect(nonEmptyBuckets).toHaveLength(2)

      Iterable.forEach(nonEmptyBuckets, (bucket) => {
        expect(bucket.total).toBe(2)
        expect(bucket.bugCount).toBe(1)
        expect(bucket.bugSharePercent).toBeCloseTo(0.5, 5)
      })

      const emptyBuckets = metrics.bugShareOverTime.filter((bucket) => bucket.total === 0)

      expect(emptyBuckets).not.toHaveLength(0)
      expect(emptyBuckets.every((bucket) => bucket.bugCount === 0 && !Object.hasOwn(bucket, 'bugSharePercent'))).toBe(
        true,
      )
      expect(metrics.bugTypeTracked).toBe(true)
    },
  ],

  /*
   * PROJ-341: a workspace with no "bug"-keyed task type (renamed/deleted default) must
   * produce a clearly-distinguishable state, not indistinguishable "0 bugs, tracked".
   */
  [
    "flags bugTypeTracked false when no 'bug'-keyed task type exists in the workspace",
    async (): Promise<void> => {
      const { projectId, slug, stampFlowTimestamps, token, userId, workspaceId } = await seedFlowMetricsFixture()
      const now = currentEpochSeconds()
      await seedTaskType(workspaceId, { key: 'defect', name: 'Defect' })
      const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Untracked' })
      await stampFlowTimestamps(issue.id, { doneAt: now })

      const res = await fetchNativeApi(
        `http://localhost/api/projects/${projectId}/flow-metrics?since=${now - 86_400}&until=${now}`,
        { headers: authHeaders(token, slug) },
      )

      expect(res.status).toBe(200)

      const metrics = await readNativeJson(res, ApiResults.apiGetFlowMetrics)

      expect(metrics.bugTypeTracked).toBe(false)
    },
  ],
]

describe('flow metrics (PROJ-252)', () => {
  test.for(scenarios)('%s', async ([, run]) => {
    expect.hasAssertions()

    await run()
  })
})
