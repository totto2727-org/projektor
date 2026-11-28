import { Effect, Schema, Iterable } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { issuesTools } from '#api/mcp/issues.ts'
import { env } from '#api/test/fixture-api.ts'
import { seedIssue, seedProjectFixture, toolError } from '#api/test/helpers.ts'
import {
  JsonRecordResponse,
  TitleItemsResponse,
  parseNativeMcpText,
  IdListResponse,
  readNativeMcpResultText,
} from '#api/test/response-json.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { callIssueFixtureMcpTool } from './scenario-fixture.ts'

describe('covers PROJ-931 — compact MCP responses', () => {
  test('get_issues fetches up to 50 issues in one call by ref and id', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Batch A' })
    const currentIssue = await seedIssue(workspaceId, projectId, userId, { title: 'Batch B' })
    const row = await env.DB.prepare('SELECT key FROM projects WHERE id = ?').bind(projectId).first<{ key: string }>()
    assert.exists(row)
    const ref = `${row.key}-${issue.number}`

    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { ids: [currentIssue.id], refs: [ref] },
      name: 'get_issues',
    })
    expect(res.error).toBeUndefined()
    const data = parseNativeMcpText(readNativeMcpResultText(res.result), TitleItemsResponse)
    const titles = data.items.map((item) => item.title).toSorted()
    expect(titles).toStrictEqual(['Batch A', 'Batch B'])
  })

  test('fields:[...] always returns every named key: real value, or null when unset', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const { id } = await seedIssue(workspaceId, projectId, userId, { title: 'Null fields test' })
    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { fields: ['id', 'assignee_id', 'sprint_id', 'links', 'rollup'], id },
      name: 'get_issue',
    })
    expect(res.error).toBeUndefined()
    const issue = parseNativeMcpText(readNativeMcpResultText(res.result), JsonRecordResponse)
    // Requested fields retain their values and unrequested fields stay absent.
    expect(Object.keys(issue).toSorted()).toStrictEqual(['assignee_id', 'id', 'links', 'rollup', 'sprint_id'])
    // oxlint-disable-next-line unicorn/no-null -- Selected unset assignee and sprint keys must both survive the MCP fields projection.
    expect(issue).toMatchObject({ id, assignee_id: null, sprint_id: null, links: [], rollup: { total: 0 } })
  })

  test('get_issues rejects more than 50 combined ids', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const ids = await runTestEffect(Effect.replicateEffect(fixtureUuid, 51))
    const res = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { ids }, name: 'get_issues' })
    expect(res.error).toBeUndefined()
    expect(toolError(res)?.code).toBe('validation')
  })

  test('get_issues preserves request order and reports unresolved/invisible refs+ids as missing', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Order A' })
    const currentIssue = await seedIssue(workspaceId, projectId, userId, { title: 'Order B' })
    const row = await env.DB.prepare('SELECT key FROM projects WHERE id = ?').bind(projectId).first<{ key: string }>()
    assert.exists(row)
    const refA = `${row.key}-${issue.number}`
    const missingRef = `${row.key}-999999`
    const missingId = await runTestEffect(fixtureUuid)

    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { ids: [missingId, currentIssue.id], refs: [missingRef, refA] },
      name: 'get_issues',
    })
    expect(res.error).toBeUndefined()
    const data = parseNativeMcpText(
      readNativeMcpResultText(res.result),
      Schema.Struct({
        items: IdListResponse,
        missing: Schema.Array(Schema.String).pipe(Schema.mutable),
      }),
    )
    expect(data.items.map((item) => item.id)).toStrictEqual([issue.id, currentIssue.id])
    expect(data.missing).toStrictEqual([missingRef, missingId])
  })

  test("every compacting tool's description states the omission contract", async () => {
    expect.hasAssertions()
    await seedProjectFixture({
      role: 'owner',
    })
    Iterable.forEach(['get_issue', 'list_issues', 'get_issues'], (name) => {
      const tool = issuesTools.find((candidate) => candidate.name === name)
      expect(tool?.description).toContain('Omitted keys are null/empty/false; pass verbose:true for the raw shape.')
    })
  })
})
