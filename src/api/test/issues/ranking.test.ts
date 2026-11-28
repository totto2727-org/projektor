import { Predicate, Schema, Iterable } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { seedIssue } from '#api/test/helpers.ts'
import { IssueTitlesResponse, parseNativeMcpText, readNativeMcpResultText } from '#api/test/response-json.ts'
import { runIndexedInOrder } from '#tests/run-effect.ts'

import { seedPrioritizedMcpFixture } from './scenario-fixture.ts'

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
