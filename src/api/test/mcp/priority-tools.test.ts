import { Predicate, Schema, Iterable } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { seedFixture, seedIssue } from '#api/test/helpers.ts'
import { IssueTitlesResponse, parseNativeMcpText } from '#api/test/response-json.ts'

import { seedTestData, callMcpTool, rankedIssues, rankedDetails } from './endpoint-fixture.ts'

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
