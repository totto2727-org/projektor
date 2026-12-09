import { describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { authHeaders, seedIssue, seedProjectFixture } from './helpers.ts'
import { callIssueFixtureMcpTool } from './issues/scenario-fixture.ts'
import { fetchNativeApi } from './native-fetch.ts'
import {
  JsonRecordResponse,
  ItemsResponse,
  parseNativeMcpText,
  readNativeJson,
  readNativeMcpResultText,
} from './response-json.ts'

describe('covers PROJ-931 — compact MCP responses', () => {
  test('covers MCP tool result text is minified (no pretty-printing whitespace)', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    await seedIssue(workspaceId, projectId, userId, { title: 'Minified check' })
    const res = await callIssueFixtureMcpTool(issueMcpFixture, { name: 'list_issues' })

    expect(res.error).toBeUndefined()

    const text = readNativeMcpResultText(res.result)

    expect(text).not.toContain('\n')
    expect(text).not.toContain('  ')
    expect(parseNativeMcpText(text, ItemsResponse).items).toBeInstanceOf(globalThis.Array)
  })

  test('covers REST get_issue keeps empty collections while omitting absent relationships', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedProjectFixture({
      role: 'owner',
    })
    const { id } = await seedIssue(workspaceId, projectId, userId, { title: 'REST unaffected' })
    const res = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(res, Schema.Record(Schema.String, Schema.Unknown))

    // The relationship keys are absent, but empty collections are still part of a complete issue.
    expect(issue.links).toStrictEqual([])
    expect(issue.customFields).toStrictEqual([])
    expect(['sprint_id', 'assignee_id', 'parent_id'].filter((field) => field in issue)).toStrictEqual([])
  })

  test('get_issue omits empty links/rollup/customFields and absent sprint/assignee/parent/labels by default', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const { id } = await seedIssue(workspaceId, projectId, userId, { title: 'Compact me' })
    const res = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { id }, name: 'get_issue' })

    expect(res.error).toBeUndefined()

    const issue = parseNativeMcpText(readNativeMcpResultText(res.result), JsonRecordResponse)

    expect(
      ['links', 'rollup', 'customFields', 'sprint_id', 'assignee_id', 'parent_id', 'labels'].filter(
        (field) => field in issue,
      ),
    ).toStrictEqual([])
    // Non-empty/non-default fields survive untouched.
    expect(issue.title).toBe('Compact me')
  })

  test('get_issue with verbose:true keeps present empty collections without returning missing relationships', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const { id } = await seedIssue(workspaceId, projectId, userId, { title: 'Verbose me' })
    const res = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { id, verbose: true }, name: 'get_issue' })

    expect(res.error).toBeUndefined()

    const issue = parseNativeMcpText(readNativeMcpResultText(res.result), JsonRecordResponse)

    expect(issue).toMatchObject({
      links: [],
      customFields: [],
    })
    expect(['sprint_id', 'assignee_id', 'parent_id'].filter((field) => field in issue)).toStrictEqual([])
    expect(issue).toHaveProperty('rollup')
  })
})
