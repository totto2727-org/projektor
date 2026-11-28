import { Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { seedCustomFieldDef, seedCustomFieldValue, seedFixture, seedIssue } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { parseNativeMcpText } from '#api/test/response-json.ts'
import { runIndexedInOrder } from '#tests/run-effect.ts'

import { seedTestData, callMcpTool, rankedIssues, rankedDetails } from './endpoint-fixture.ts'

describe('covers MCP endpoint', () => {
  test('get_prioritized_issues respects limit parameter', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const { user } = await seedFixture()
    await runIndexedInOrder(5, async (index): Promise<void> => {
      await seedIssue(workspaceId, projectId, user.id, { title: `Issue ${index}` })
    })

    const res = await callMcpTool(
      workspaceId,
      { arguments: { limit: 2, includeNotReady: true }, name: 'get_prioritized_issues' },
      headers,
    )
    const data = parseNativeMcpText(
      res.result.content[0].text,
      Schema.Struct({ issues: Schema.Array(Schema.Unknown).pipe(Schema.mutable) }),
    )
    expect(data.issues).toHaveLength(2)
  })

  test('get_prioritized_issues boosts issues with higher in-degree', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const { user } = await seedFixture()
    const target = await seedIssue(workspaceId, projectId, user.id, {
      priority: 'none',
      title: 'Target',
    })
    const blocker = await seedIssue(workspaceId, projectId, user.id, {
      priority: 'none',
      title: 'Blocker',
    })

    // Target is blocked by blocker → target gets in-degree 1
    await fetchNativeApi(
      `http://localhost/api/issues/${blocker.id}/links`,
      requestOptionsWithBody('POST', headers, JSON.stringify({ targetIssueId: target.id, type: 'blocks' })),
    )

    const res = await callMcpTool(
      workspaceId,
      { arguments: { includeNotReady: true }, name: 'get_prioritized_issues' },
      headers,
    )
    const data = parseNativeMcpText(res.result.content[0].text, rankedDetails)
    const targetRow = data.issues.find((issue) => issue.title === 'Target')
    const blockerRow = data.issues.find((issue) => issue.title === 'Blocker')
    expect(targetRow).toMatchObject({ _score_breakdown: { centrality: 1 } })
    expect(blockerRow).toMatchObject({ _score_breakdown: { centrality: 0 } })
  })

  test('get_prioritized_issues uses story points custom field in scoring', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const { user } = await seedFixture()
    const fieldDef = await seedCustomFieldDef(workspaceId, {
      key: 'story_points',
      label: 'Story Points',
      type: 'number',
    })
    const small = await seedIssue(workspaceId, projectId, user.id, {
      priority: 'none',
      title: 'Small (1pt)',
    })
    const large = await seedIssue(workspaceId, projectId, user.id, {
      priority: 'none',
      title: 'Large (8pt)',
    })
    await seedCustomFieldValue(small.id, fieldDef.id, '1')
    await seedCustomFieldValue(large.id, fieldDef.id, '8')

    const res = await callMcpTool(
      workspaceId,
      { arguments: { includeNotReady: true }, name: 'get_prioritized_issues' },
      headers,
    )
    const data = parseNativeMcpText(res.result.content[0].text, rankedIssues)
    const smallRow = data.issues.find((issue) => issue.title === 'Small (1pt)')
    const largeRow = data.issues.find((issue) => issue.title === 'Large (8pt)')
    // Smaller story points → higher score (1/sp is larger for small sp)
    assert.exists(largeRow)
    assert.exists(smallRow)
    const { _score: smallScore } = smallRow
    const { _score: largeScore } = largeRow
    expect(smallScore).toBeGreaterThan(largeScore)
  })
})
