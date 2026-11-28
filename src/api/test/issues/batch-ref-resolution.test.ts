import { Effect, Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { authHeaders, seedIssue, seedProjectFixture, toolError } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import {
  JsonRecordResponse,
  RecordItemsResponse,
  parseNativeMcpText,
  IdListResponse,
  readNativeJson,
  readNativeMcpResultText,
} from '#api/test/response-json.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { readFixtureProjectKey, callIssueFixtureMcpTool } from './scenario-fixture.ts'

describe('covers PROJ-931 — compact MCP responses', () => {
  test('get_issues lists a repeated missing ref once', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId } = issueMcpFixture
    const ref = `${await readFixtureProjectKey(projectId)}-999999`
    const res = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { refs: [ref, ref] }, name: 'get_issues' })
    const data = parseNativeMcpText(
      readNativeMcpResultText(res.result),
      Schema.Struct({ missing: Schema.Array(Schema.String).pipe(Schema.mutable) }),
    )
    expect(data.missing).toStrictEqual([ref])
  })

  test('get_issues omits body unless includeBody:true', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Bodied' })
    await env.DB.prepare('UPDATE issues SET body = ? WHERE id = ?').bind('hello', issue.id).run()
    const without = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { ids: [issue.id] },
      name: 'get_issues',
    })
    const parsedResult = parseNativeMcpText(readNativeMcpResultText(without.result), RecordItemsResponse)
    expect(parsedResult.items[0]).not.toHaveProperty('body')
    const withBody = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { ids: [issue.id], includeBody: true },
      name: 'get_issues',
    })
    const withBodyPayload = parseNativeMcpText(readNativeMcpResultText(withBody.result), RecordItemsResponse)
    expect(withBodyPayload.items[0].body).toBe('hello')
  })

  test('fields keeps false as false and rejects unknown field names', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const { id } = await seedIssue(workspaceId, projectId, userId, { title: 'Audit flag' })
    const ok = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { fields: ['needs_audit'], id },
      name: 'get_issue',
    })
    const issue = parseNativeMcpText(readNativeMcpResultText(ok.result), JsonRecordResponse)
    expect(issue.needs_audit).toBe(false)

    const typo = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { fields: ['titel'], id },
      name: 'get_issue',
    })
    expect(toolError(typo)?.code).toBe('validation')
    const proto = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { fields: ['constructor'], id },
      name: 'get_issue',
    })
    expect(toolError(proto)?.code).toBe('validation')
  })

  test('covers REST /api/issues/batch: refs with spaces, missing in request order, 400 over 50', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedProjectFixture({
      role: 'owner',
    })
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'REST ref A' })
    const key = await readFixtureProjectKey(projectId)
    const gone = `${key}-999999`
    const res = await fetchNativeApi(
      `http://localhost/api/issues/batch?refs=${encodeURIComponent(`${gone}, ${key}-${issue.number}`)}`,
      { headers: authHeaders(token, slug) },
    )
    expect(res.status).toBe(200)
    const dataShape = Schema.Struct({
      items: IdListResponse,
      missing: Schema.Array(Schema.String).pipe(Schema.mutable),
    })
    const data = await readNativeJson(res, dataShape)
    expect(data.items.map((item) => item.id)).toStrictEqual([issue.id])
    expect(data.missing).toStrictEqual([gone])

    const issueIds = await runTestEffect(Effect.replicateEffect(fixtureUuid, 51))
    const ids = issueIds.join(',')
    const tooMany = await fetchNativeApi(`http://localhost/api/issues/batch?ids=${ids}`, {
      headers: authHeaders(token, slug),
    })
    expect(tooMany.status).toBe(400)
  })
})
