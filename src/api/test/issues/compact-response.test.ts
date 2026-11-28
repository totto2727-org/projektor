import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedIssue, seedProjectFixture } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import {
  JsonRecordResponse,
  ItemsResponse,
  parseNativeMcpText,
  readNativeJson,
  readNativeMcpResultText,
} from '#api/test/response-json.ts'

import { callIssueFixtureMcpTool } from './scenario-fixture.ts'

describe('covers PROJ-931 — compact MCP responses', () => {
  test('covers MCP tool result text is minified (no pretty-printing whitespace)', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    await seedIssue(workspaceId, projectId, userId, { title: 'Minified check' })
    const res = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: {}, name: 'list_issues' })
    expect(res.error).toBeUndefined()
    const text = readNativeMcpResultText(res.result)
    expect(text).not.toContain('\n')
    expect(text).not.toContain('  ')
    expect(parseNativeMcpText(text, ItemsResponse).items).toBeInstanceOf(globalThis.Array)
  })

  test('covers REST get_issue is still pretty-shaped (unaffected) and keeps null/empty fields', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedProjectFixture({
      role: 'owner',
    })
    const { id } = await seedIssue(workspaceId, projectId, userId, { title: 'REST unaffected' })
    const res = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(res, Schema.Record(Schema.String, Schema.Unknown))
    // REST keeps the full shape: empty/null fields are still present.
    expect(issue.links).toStrictEqual([])
    expect(issue.customFields).toStrictEqual([])
    expect(issue.sprint_id).toBeNull()
    expect(issue.assignee_id).toBeNull()
    expect(issue.parent_id).toBeNull()
  })

  test('get_issue omits empty links/rollup/customFields and null sprint/assignee/parent/labels by default', async () => {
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

  test('get_issue with verbose:true restores the full shape', async () => {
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
      // oxlint-disable-next-line unicorn/no-null -- Verbose MCP output retains the sprint_id key for an issue without that relationship.
      sprint_id: null,
      // oxlint-disable-next-line unicorn/no-null -- Verbose MCP output retains the assignee_id key for an issue without that relationship.
      assignee_id: null,
      // oxlint-disable-next-line unicorn/no-null -- Verbose MCP output retains the parent_id key for an issue without that relationship.
      parent_id: null,
    })
    expect(issue).toHaveProperty('rollup')
  })
})
