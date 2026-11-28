import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedIssue, seedProjectFixture, toolError } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import {
  parseNativeMcpText,
  IdListResponse,
  TitleListResponse,
  readNativeJson,
  readNativeMcpResultText,
} from '#api/test/response-json.ts'

import { readFixtureProjectKey, callIssueFixtureMcpTool } from './scenario-fixture.ts'

describe('covers PROJ-931 — compact MCP responses', () => {
  test('verbose/fields wrong types are rejected with a validation tool error before reaching the service', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const { id } = await seedIssue(workspaceId, projectId, userId, { title: 'Bad opts' })
    const badVerbose = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { id, verbose: 'yes' },
      name: 'get_issue',
    })
    expect(toolError(badVerbose)?.code).toBe('validation')

    const badFields = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { fields: 'nope', id },
      name: 'get_issue',
    })
    expect(toolError(badFields)?.code).toBe('validation')

    const badFieldsList = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { fields: [1, 2] },
      name: 'list_issues',
    })
    expect(toolError(badFieldsList)?.code).toBe('validation')
  })

  test('covers REST GET /api/issues/batch has parity with the MCP get_issues tool', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedProjectFixture({
      role: 'owner',
    })
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'REST Batch A' })
    const currentIssue = await seedIssue(workspaceId, projectId, userId, { title: 'REST Batch B' })
    const res = await fetchNativeApi(`http://localhost/api/issues/batch?ids=${issue.id},${currentIssue.id}`, {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(200)
    const dataShape = Schema.Struct({
      items: TitleListResponse,
    })
    const data = await readNativeJson(res, dataShape)
    expect(data.items.map((item) => item.title).toSorted()).toStrictEqual(['REST Batch A', 'REST Batch B'])
  })

  test('covers PROJ-931: get_issue MCP bytes drop by at least 40% vs the full pretty shape', async ({ annotate }) => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, slug, token, userId, workspaceId } = issueMcpFixture
    /*
     * A "typical" seeded issue per the ticket: no assignee, no custom fields, no
     * children/parent, no links — exactly the empty/default fields PROJ-931 targets.
     */
    const { id } = await seedIssue(workspaceId, projectId, userId, {
      priority: 'high',
      title: 'A typical seeded issue for byte measurement',
    })

    /*
     * "Before": the full shape, pretty-printed — what every MCP tool result looked like
     * pre-PROJ-931 (REST returns exactly this shape and formatting is reproduced here).
     */
    const restRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const fullIssue = await restRes.json()
    const beforeBytes = JSON.stringify(fullIssue, undefined, 2).length

    // "After": the actual MCP get_issue tool result (minified + compacted).
    const mcpRes = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { id }, name: 'get_issue' })
    const afterBytes = readNativeMcpResultText(mcpRes.result).length

    const reduction = (beforeBytes - afterBytes) / beforeBytes
    await annotate(`PROJ-931 get_issue bytes: before=${beforeBytes} after=${afterBytes}`)
    expect(reduction).toBeGreaterThanOrEqual(0.4)
    // Omission must pull its own weight, not hide behind minification alone.
    expect(afterBytes).toBeLessThan(JSON.stringify(fullIssue).length * 0.8)
  })

  test('get_issues resolves zero-padded refs like get_issue does', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Padded' })
    const padded = `${await readFixtureProjectKey(projectId)}-00${issue.number}`
    const res = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { refs: [padded] }, name: 'get_issues' })
    const data = parseNativeMcpText(
      readNativeMcpResultText(res.result),
      Schema.Struct({
        items: IdListResponse,
        missing: Schema.Array(Schema.String).pipe(Schema.mutable),
      }),
    )
    expect(data.items.map((item) => item.id)).toStrictEqual([issue.id])
    expect(data.missing).toStrictEqual([])
  })
})
