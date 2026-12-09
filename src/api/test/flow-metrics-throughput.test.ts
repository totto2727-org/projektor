import { describe, test, expect } from '@effect/vitest'
import { Iterable, DateTime, Option } from 'effect'

import { ApiResults } from '#contracts/api-results.ts'
import { currentEpochSeconds, utcMidnightMilliseconds } from '#contracts/time.ts'

import { seedFlowMetricsFixture } from './flow-metrics-test-fixture.ts'
import { seedIssue, authHeaders } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'

const scenarios: [title: string, run: () => Promise<void>][] = [
  [
    'buckets throughput weekly and excludes issues outside the window',
    async (): Promise<void> => {
      expect.hasAssertions()

      const { projectId, slug, stampFlowTimestamps, token, userId, workspaceId } = await seedFlowMetricsFixture()
      const thisWeekIssue = await seedIssue(workspaceId, projectId, userId, { title: 'This week' })
      const lastWeekIssue = await seedIssue(workspaceId, projectId, userId, { title: 'Last week' })
      const outsideWindowIssue = await seedIssue(workspaceId, projectId, userId, { title: 'Too old' })
      const WEEK = 7 * 86_400
      const now = currentEpochSeconds()
      const since = now - 3 * WEEK
      const until = now

      await stampFlowTimestamps(thisWeekIssue.id, {
        claimedAt: now - 50,
        doneAt: now,
        readyAt: now - 100,
      })

      await stampFlowTimestamps(lastWeekIssue.id, {
        claimedAt: now - WEEK - 50,
        doneAt: now - WEEK,
        readyAt: now - WEEK - 100,
      })

      await stampFlowTimestamps(outsideWindowIssue.id, {
        claimedAt: now - 10 * WEEK + 50,
        doneAt: now - 10 * WEEK + 100,
        readyAt: now - 10 * WEEK,
      })

      const res = await fetchNativeApi(
        `http://localhost/api/projects/${projectId}/flow-metrics?since=${since}&until=${until}`,
        { headers: authHeaders(token, slug) },
      )

      expect(res.status).toBe(200)

      const metrics = await readNativeJson(res, ApiResults.apiGetFlowMetrics)

      const totalCounted = metrics.throughputOverTime.reduce((sum, bucket) => sum + bucket.count, 0)

      expect(totalCounted).toBe(2)
      expect(metrics.throughputOverTime.length).toBeGreaterThan(0)

      Iterable.forEach(metrics.throughputOverTime, (bucket) => {
        expect(bucket.bucketStart).toMatch(/^\d{4}-\d{2}-\d{2}$/u)
      })
    },
  ],

  [
    'excludes an issue completed just before `since` even though it falls in the aligned first bucket',
    async (): Promise<void> => {
      const { projectId, slug, stampFlowTimestamps, token, userId, workspaceId } = await seedFlowMetricsFixture()
      const WEEK = 7 * 86_400
      const now = currentEpochSeconds()
      const since = now - 2 * WEEK
      const until = now

      const justInsideIssue = await seedIssue(workspaceId, projectId, userId, {
        title: 'Just inside since',
      })
      await stampFlowTimestamps(justInsideIssue.id, {
        claimedAt: since - 50,
        doneAt: since + 10,
        readyAt: since - 100,
      })

      const justOutsideIssue = await seedIssue(workspaceId, projectId, userId, {
        title: 'Just before since, same aligned bucket',
      })
      await stampFlowTimestamps(justOutsideIssue.id, {
        claimedAt: since - 150,
        doneAt: since - 10,
        readyAt: since - 200,
      })

      const res = await fetchNativeApi(
        `http://localhost/api/projects/${projectId}/flow-metrics?since=${since}&until=${until}`,
        { headers: authHeaders(token, slug) },
      )

      expect(res.status).toBe(200)

      const metrics = await readNativeJson(res, ApiResults.apiGetFlowMetrics)

      const totalCounted = metrics.throughputOverTime.reduce((sum, bucket) => sum + bucket.count, 0)

      expect(totalCounted).toBe(1)
    },
  ],

  [
    'aligns weekly bucketStart labels to Monday',
    async (): Promise<void> => {
      expect.hasAssertions()

      const { projectId, slug, token } = await seedFlowMetricsFixture()
      const res = await fetchNativeApi(
        `http://localhost/api/projects/${projectId}/flow-metrics?since=${currentEpochSeconds() - 4 * 7 * 86_400}`,
        { headers: authHeaders(token, slug) },
      )

      expect(res.status).toBe(200)

      const metrics = await readNativeJson(res, ApiResults.apiGetFlowMetrics)

      Iterable.forEach(metrics.throughputOverTime, (bucket) => {
        const instant = DateTime.make(`${bucket.bucketStart}T00:00:00Z`)
        const weekday = Option.map(instant, DateTime.getPartUtc('weekDay'))

        // 1 === Monday
        expect(weekday).toStrictEqual(Option.some(1))
      })
    },
  ],

  [
    'daily buckets sum to the same total as weekly buckets for the same window',
    async (): Promise<void> => {
      const { projectId, slug, stampFlowTimestamps, token, userId, workspaceId } = await seedFlowMetricsFixture()
      const WEEK = 7 * 86_400
      const issueA = await seedIssue(workspaceId, projectId, userId, { title: 'A' })
      const issueB = await seedIssue(workspaceId, projectId, userId, { title: 'B' })
      const now = currentEpochSeconds()
      const since = now - 2 * WEEK
      const until = now

      await stampFlowTimestamps(issueA.id, {
        claimedAt: now - WEEK - 50,
        doneAt: now - WEEK,
        readyAt: now - WEEK - 100,
      })
      await stampFlowTimestamps(issueB.id, {
        claimedAt: now - 50,
        doneAt: now,
        readyAt: now - 100,
      })

      const weeklyRes = await fetchNativeApi(
        `http://localhost/api/projects/${projectId}/flow-metrics?since=${since}&until=${until}&granularity=week`,
        { headers: authHeaders(token, slug) },
      )
      const dailyRes = await fetchNativeApi(
        `http://localhost/api/projects/${projectId}/flow-metrics?since=${since}&until=${until}&granularity=day`,
        { headers: authHeaders(token, slug) },
      )

      expect(weeklyRes.status).toBe(200)
      expect(dailyRes.status).toBe(200)

      const weekly = await readNativeJson(weeklyRes, ApiResults.apiGetFlowMetrics)
      const daily = await readNativeJson(dailyRes, ApiResults.apiGetFlowMetrics)

      const weeklyTotal = weekly.throughputOverTime.reduce((sum, bucket) => sum + bucket.count, 0)
      const dailyTotal = daily.throughputOverTime.reduce((sum, bucket) => sum + bucket.count, 0)

      expect(dailyTotal).toBe(weeklyTotal)
      expect(dailyTotal).toBe(2)
    },
  ],

  [
    'defaults the throughput window to Monday-of-current-week minus 5 weeks',
    async (): Promise<void> => {
      const { getFlowMetrics, projectId, stampFlowTimestamps, userId, workspaceId } = await seedFlowMetricsFixture()
      const WEEK = 7 * 86_400
      const DAY = 86_400
      const now = currentEpochSeconds()

      const oldIssue = await seedIssue(workspaceId, projectId, userId, { title: 'Old' })
      await stampFlowTimestamps(oldIssue.id, {
        claimedAt: now - 7 * WEEK + 100,
        doneAt: now - 7 * WEEK + 200,
        readyAt: now - 7 * WEEK,
      })
      const recentIssue = await seedIssue(workspaceId, projectId, userId, { title: 'Recent' })
      await stampFlowTimestamps(recentIssue.id, {
        claimedAt: now - 50,
        doneAt: now,
        readyAt: now - 100,
      })

      const metrics = await getFlowMetrics()

      const total = metrics.throughputOverTime.reduce((sum, bucket) => sum + bucket.count, 0)

      expect(total).toBe(1)

      const earliestBucket = metrics.throughputOverTime[0]?.bucketStart

      expect(earliestBucket).toBeDefined()

      const dayIndex = Math.floor(utcMidnightMilliseconds(earliestBucket) / 1000 / DAY)
      const daysSinceMonday = ((dayIndex % 7) + 7 - 4) % 7
      const mondayIndex = dayIndex - daysSinceMonday
      const nowDayIndex = Math.floor(now / DAY)
      const nowDaysSinceMonday = ((nowDayIndex % 7) + 7 - 4) % 7
      const currentMondayIndex = nowDayIndex - nowDaysSinceMonday

      expect(mondayIndex).toBe(currentMondayIndex - 5 * 7)
    },
  ],

  [
    'returns an empty throughput series for a project with no completed issues',
    async (): Promise<void> => {
      const { getFlowMetrics } = await seedFlowMetricsFixture()
      const metrics = await getFlowMetrics()

      expect(Array.isArray(metrics.throughputOverTime)).toBe(true)
      expect(metrics.throughputOverTime.every((bucket) => bucket.count === 0)).toBe(true)
    },
  ],
]

describe('flow metrics (PROJ-252)', () => {
  test.for(scenarios)('%s', async ([, run]) => {
    expect.hasAssertions()

    await run()
  })
})
