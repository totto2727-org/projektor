import { describe, expect, test } from 'vite-plus/test'

import { seedIssue, toolError } from '#api/test/helpers.ts'
import {
  IssueTitlesResponse,
  TitleItemsResponse,
  parseNativeMcpText,
  readNativeMcpResultText,
} from '#api/test/response-json.ts'

import { seedIssueRefFixture, callIssueFixtureMcpTool } from './scenario-fixture.ts'

describe('covers PROJ-713 — write tools resolve refs/keys server-side', () => {
  test('search_issues with a visible project key returns matching results', async () => {
    const issueMcpFixture = await seedIssueRefFixture()
    const { projectId, projectKey } = issueMcpFixture
    const createRes = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { projectId, title: 'Findable via key search' },
      name: 'create_issue',
    })
    expect(createRes.error).toBeUndefined()

    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { projectId: projectKey, query: 'Findable' },
      name: 'search_issues',
    })
    expect(res.error).toBeUndefined()
    const results = parseNativeMcpText(readNativeMcpResultText(res.result), TitleItemsResponse).items
    expect(results.map((result) => result.title)).toContain('Findable via key search')
  })

  test('get_prioritized_issues with a visible project key returns results', async () => {
    const issueMcpFixture = await seedIssueRefFixture()
    const { projectId, projectKey, userId, workspaceId } = issueMcpFixture
    await seedIssue(workspaceId, projectId, userId, {
      priority: 'urgent',
      title: 'Prioritizable',
    })

    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { includeNotReady: true, projectId: projectKey },
      name: 'get_prioritized_issues',
    })
    expect(res.error).toBeUndefined()
    const { issues } = parseNativeMcpText(readNativeMcpResultText(res.result), IssueTitlesResponse)
    expect(issues.map((issue) => issue.title)).toContain('Prioritizable')
  })

  test('list_issues rejects an unrecognized param with the field name in the error', async () => {
    const issueMcpFixture = await seedIssueRefFixture()
    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { parentRef: 'PROJ-1' },
      name: 'list_issues',
    })
    expect(res.error).toBeUndefined()
    expect(toolError(res)?.code).toBe('validation')
    const err = toolError(res)
    expect(`${err?.message} ${JSON.stringify(err?.fields)} ${err?.hint}`).toContain('parentRef')
  })
})
