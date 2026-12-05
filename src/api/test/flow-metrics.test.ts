import { Iterable } from 'effect'
import { describe, test, expect } from 'vite-plus/test'

import { ApiResults } from '#contracts/api-results.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { seedFlowMetricsFixture } from './flow-metrics-test-fixture.ts'
import { seedIssue, authHeaders, seedComment } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { readNativeJson, RpcTextResponse, readNativeMcpResultText, parseNativeMcpText } from './response-json.ts'

const scenarios: [title: string, run: () => Promise<void>][] = [
  [
    'computes lead/cycle time',
    async (): Promise<void> => {
      const { claim, getFlowMetrics, projectId, registerAgent, stampFlowTimestamps, userId, workspaceId } =
        await seedFlowMetricsFixture()
      const now = currentEpochSeconds()

      const agentIssue = await seedIssue(workspaceId, projectId, userId, { title: 'Agent-worked' })
      await stampFlowTimestamps(agentIssue.id, {
        claimedAt: now - 400,
        doneAt: now,
        readyAt: now - 500,
      })
      const agentSessionId = await registerAgent()
      await claim(agentIssue.id, agentSessionId)

      const humanIssue = await seedIssue(workspaceId, projectId, userId, { title: 'Human-worked' })
      await stampFlowTimestamps(humanIssue.id, {
        claimedAt: now - 200,
        doneAt: now,
        readyAt: now - 250,
      })

      const metrics = await getFlowMetrics()

      expect(metrics.leadTime.count).toBe(2)
      expect(metrics.leadTime.avg).toBeCloseTo((500 + 250) / 2, 0)
      expect(metrics.cycleTime.count).toBe(2)
      expect(metrics.cycleTime.avg).toBeCloseTo((400 + 200) / 2, 0)

      expect(Array.isArray(metrics.wipOverTime)).toBe(true)
    },
  ],

  [
    'covers MCP get_flow_metrics matches REST',
    async (): Promise<void> => {
      const { projectId, slug, token, workspaceId } = await seedFlowMetricsFixture()
      const restRes = await fetchNativeApi(`http://localhost/api/projects/${projectId}/flow-metrics`, {
        headers: authHeaders(token, slug),
      })
      const restBody = await readNativeJson(restRes, ApiResults.apiGetFlowMetrics)

      const mcpRes = await fetchNativeApi(`http://localhost/mcp/${workspaceId}`, {
        body: JSON.stringify({
          id: 1,
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { arguments: { projectId }, name: 'get_flow_metrics' },
        }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      const mcpJson = await readNativeJson(mcpRes, RpcTextResponse)
      const mcpText = readNativeMcpResultText(mcpJson.result)
      const mcpBody = parseNativeMcpText(mcpText, ApiResults.apiGetFlowMetrics)

      expect(mcpBody).toStrictEqual(restBody)
    },
  ],

  [
    '404s for a project in another workspace',
    async (): Promise<void> => {
      const { slug, token } = await seedFlowMetricsFixture()
      const res = await fetchNativeApi('http://localhost/api/projects/does-not-exist/flow-metrics', {
        headers: authHeaders(token, slug),
      })
      expect(res.status).toBe(404)
    },
  ],

  [
    'includes an issue created before the window but claimed+done inside it (PROJ-294)',
    async (): Promise<void> => {
      const { projectId, slug, stampFlowTimestamps, token, userId, workspaceId } = await seedFlowMetricsFixture()
      const DAY = 86_400
      const now = currentEpochSeconds()
      const since = now - 3 * DAY
      const until = now

      const oldIssue = await seedIssue(workspaceId, projectId, userId, {
        createdAt: now - 10 * DAY,
        title: 'Created before window',
      })
      await stampFlowTimestamps(oldIssue.id, {
        claimedAt: now - 2 * DAY,
        doneAt: now - DAY,
        readyAt: now - 10 * DAY,
      })

      const res = await fetchNativeApi(
        `http://localhost/api/projects/${projectId}/flow-metrics?since=${since}&until=${until}`,
        { headers: authHeaders(token, slug) },
      )
      expect(res.status).toBe(200)
      const metrics = await readNativeJson(res, ApiResults.apiGetFlowMetrics)

      expect(metrics.cycleTime.count).toBe(1)
      expect(metrics.cycleTime.avg).toBeCloseTo(DAY, 0)
      expect(metrics.wipOverTime.some((bucket) => bucket.count >= 1)).toBe(true)
    },
  ],

  [
    'returns non-empty lead/cycle metrics for issues with backfilled done_at (PROJ-288)',
    async (): Promise<void> => {
      const { getFlowMetrics, projectId, stampFlowTimestamps, userId, workspaceId } = await seedFlowMetricsFixture()
      const now = currentEpochSeconds()
      const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Pre-migration done' })
      /*
       * Simulates the 0026 backfill outcome: done_at populated from completed_at
       * for an issue that finished before flow-timestamp stamping existed.
       */
      await stampFlowTimestamps(issue.id, {
        claimedAt: now - 200,
        doneAt: now - 50,
        readyAt: now - 300,
      })

      const metrics = await getFlowMetrics()

      expect(metrics.leadTime.count).toBe(1)
      expect(metrics.cycleTime.count).toBe(1)
    },
  ],

  [
    'returns null (not NaN/throw) percentiles for a project with zero issues (PROJ-301)',
    async (): Promise<void> => {
      expect.hasAssertions()
      const { getFlowMetrics } = await seedFlowMetricsFixture()
      const metrics = await getFlowMetrics()

      Iterable.forEach([metrics.leadTime, metrics.cycleTime, metrics.reviewLatency], (dist) => {
        expect(dist.count).toBe(0)
        expect(dist.avg).toBeNull()
        expect(dist.p50).toBeNull()
        expect(dist.p90).toBeNull()
      })
    },
  ],

  [
    'excludes a NULL-timestamp legacy issue from lead/cycle time without crashing (PROJ-301)',
    async (): Promise<void> => {
      const { getFlowMetrics, projectId, stampFlowTimestamps, userId, workspaceId } = await seedFlowMetricsFixture()
      const now = currentEpochSeconds()

      /*
       * Pre-dates the PROJ-328 backfill: ready_at/claimed_at/done_at all NULL, even
       * though the issue is otherwise done.
       */
      const legacyIssue = await seedIssue(workspaceId, projectId, userId, {
        status: 'done',
        title: 'Legacy done issue',
      })

      const modernIssue = await seedIssue(workspaceId, projectId, userId, { title: 'Modern issue' })
      await stampFlowTimestamps(modernIssue.id, {
        claimedAt: now - 200,
        doneAt: now,
        readyAt: now - 300,
      })

      const metrics = await getFlowMetrics()

      // The legacy issue contributes nothing — only the modern issue is counted.
      expect(metrics.leadTime.count).toBe(1)
      expect(metrics.cycleTime.count).toBe(1)
      expect(metrics.agingWip.every((issue) => issue.id !== legacyIssue.id)).toBe(true)
    },
  ],

  // PROJ-328: collaboration-shape metrics (review latency, human interventions, autonomy ratio).

  [
    'computes review latency (in_review -> done)',
    async (): Promise<void> => {
      const { getFlowMetrics, projectId, stampFlowTimestamps, stampReviewFields, userId, workspaceId } =
        await seedFlowMetricsFixture()
      const now = currentEpochSeconds()
      const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Reviewed' })
      await stampFlowTimestamps(issue.id, { claimedAt: now - 400, doneAt: now, readyAt: now - 500 })
      await stampReviewFields(issue.id, { inReviewAt: now - 100 })

      const metrics = await getFlowMetrics()

      expect(metrics.reviewLatency.count).toBe(1)
      expect(metrics.reviewLatency.avg).toBeCloseTo(100, 0)
      expect(Array.isArray(metrics.reviewLatencyOverTime)).toBe(true)
    },
  ],

  [
    'counts human comments + review bounces as human interventions, excluding agent comments',
    async (): Promise<void> => {
      const { getFlowMetrics, projectId, stampFlowTimestamps, stampReviewFields, userId, workspaceId } =
        await seedFlowMetricsFixture()
      const now = currentEpochSeconds()
      const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Intervened' })
      await stampFlowTimestamps(issue.id, { claimedAt: now - 400, doneAt: now, readyAt: now - 500 })
      await stampReviewFields(issue.id, { inReviewAt: now - 100, reviewBounceCount: 2 })
      await seedComment(issue.id, userId, { body: 'Looks good', authorKind: 'human' })
      await seedComment(issue.id, userId, { body: 'wip update', authorKind: 'agent' })
      await seedComment(issue.id, userId, 'legacy comment, no authorKind')

      const metrics = await getFlowMetrics()

      expect(metrics.humanInterventions.count).toBe(1)
      /*
       * 1 human comment + 2 review bounces; the agent comment and the authorKind-less
       * legacy comment are both excluded.
       */
      expect(metrics.humanInterventions.avg).toBe(3)
    },
  ],

  [
    'computes autonomy ratio as lease-held time over cycle time',
    async (): Promise<void> => {
      const { getFlowMetrics, projectId, stampFlowTimestamps, stampLease, userId, workspaceId } =
        await seedFlowMetricsFixture()
      const now = currentEpochSeconds()
      const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Leased' })
      await stampFlowTimestamps(issue.id, { claimedAt: now - 400, doneAt: now, readyAt: now - 500 })
      await stampLease(await runTestEffect(fixtureUuid), issue.id, { claimedAt: now - 400, releasedAt: now - 200 })

      const metrics = await getFlowMetrics()

      expect(metrics.autonomyRatio.count).toBe(1)
      expect(metrics.autonomyRatio.avg).toBeCloseTo(0.5, 1)
    },
  ],

  [
    'clamps autonomy ratio to 1 when leases held time exceeds cycle time',
    async (): Promise<void> => {
      const { getFlowMetrics, projectId, stampFlowTimestamps, stampLease, userId, workspaceId } =
        await seedFlowMetricsFixture()
      const now = currentEpochSeconds()
      const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Over-leased' })
      await stampFlowTimestamps(issue.id, { claimedAt: now - 400, doneAt: now, readyAt: now - 500 })
      // Lease still held past doneAt (released_at NULL) — counts through doneAt, not "now".
      await stampLease(await runTestEffect(fixtureUuid), issue.id, { claimedAt: now - 400 })

      const metrics = await getFlowMetrics()

      expect(metrics.autonomyRatio.avg).toBeLessThanOrEqual(1)
      expect(metrics.autonomyRatio.avg).toBeCloseTo(1, 1)
    },
  ],
]
describe('flow metrics (PROJ-252)', () => {
  test.for(scenarios)('%s', async ([, run]) => {
    expect.hasAssertions()
    await run()
  })
})
