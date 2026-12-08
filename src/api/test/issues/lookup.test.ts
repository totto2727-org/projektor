import { describe, expect, test } from '@effect/vitest'
import { Effect, Predicate, Schema } from 'effect'

import { env } from '#api/test/fixture-api.ts'
import { authHeaders, seedIssue, seedProject, seedProjectFixture, toolError } from '#api/test/helpers.ts'
import { seedTestData, mcpCall, callMcpTool, IssuePageResponse } from '#api/test/mcp/endpoint-fixture.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import {
  readNativeJson,
  parseNativeMcpText,
  JsonRecordResponse,
  RecordItemsResponse,
  IdListResponse,
  readNativeMcpResultText,
} from '#api/test/response-json.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { seedScenarioFixture, readFixtureProjectKey, callIssueFixtureMcpTool } from './scenario-fixture.ts'

describe('issues API', () => {
  test('handles GET /api/issues/:id returns 404 for unknown id', async () => {
    const { slug, token } = await seedScenarioFixture()
    const res = await fetchNativeApi(`http://localhost/api/issues/${await runTestEffect(fixtureUuid)}`, {
      headers: authHeaders(token, slug),
    })

    expect(res.status).toBe(404)
  })

  test('handles GET /api/issues/KEY-NUMBER looks up by ref', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    // The beforeEach hook seeds a project with key='PROJ'; first issue in it is PROJ-1
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Ref issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(createRes.status).toBe(201)

    const getRes = await fetchNativeApi('http://localhost/api/issues/PROJ-1', {
      headers: authHeaders(token, slug),
    })

    expect(getRes.status).toBe(200)

    const issue = await readNativeJson(getRes, Schema.Struct({ project_key: Schema.String, title: Schema.String }))

    expect(issue.title).toBe('Ref issue')
    expect(issue.project_key).toBe('PROJ')
  })

  test('handles GET /api/issues/KEY-NUMBER resolves for a project key containing digits (PROJ-440)', async () => {
    const { slug, token, workspaceId } = await seedScenarioFixture()
    const digitProject = await seedProject(workspaceId, 'WEB2')
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId: digitProject.id, title: 'Digit-key ref issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(createRes.status).toBe(201)

    const created = await readNativeJson(createRes, Schema.Struct({ id: Schema.String, number: Schema.Number }))

    const getRes = await fetchNativeApi(`http://localhost/api/issues/WEB2-${created.number}`, {
      headers: authHeaders(token, slug),
    })

    expect(getRes.status).toBe(200)

    const issue = await readNativeJson(getRes, Schema.Struct({ project_key: Schema.String, title: Schema.String }))

    expect(issue).toMatchObject({ project_key: 'WEB2', title: 'Digit-key ref issue' })

    const commentsRes = await fetchNativeApi(`http://localhost/api/issues/WEB2-${created.number}/comments`, {
      headers: authHeaders(token, slug),
    })

    expect(commentsRes.status).toBe(200)

    const linksRes = await fetchNativeApi(`http://localhost/api/issues/WEB2-${created.number}/links`, {
      headers: authHeaders(token, slug),
    })

    expect(linksRes.status).toBe(200)
  })

  test('handles GET /api/issues/:ref with an absurdly long number is a 404, not a 500 (PROJ-440)', async () => {
    const { slug, token } = await seedScenarioFixture()
    const res = await fetchNativeApi(`http://localhost/api/issues/PROJ-${'9'.repeat(400)}`, {
      headers: authHeaders(token, slug),
    })

    expect(res.status).toBe(404)
  })

  test('handles GET /api/issues/:id includes project_key (PROJ-226 tab title regression)', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedScenarioFixture()
    const created = await seedIssue(workspaceId, projectId, userId, { title: 'By id' })

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${created.id}`, {
      headers: authHeaders(token, slug),
    })

    expect(getRes.status).toBe(200)

    const issue = await readNativeJson(getRes, Schema.Struct({ project_key: Schema.String }))

    expect(issue.project_key).toBe('PROJ')
  })
})

describe('issues KV cache', () => {
  /*
   * PROJ-359: ref lookups ("PROJ-42", the primary MCP agent read path) resolve
   * via fetchIssueByRef rather than the id-keyed cache check at the top of
   * getIssue, so they never got any cache benefit before this fix.
   */
  test('getIssue by ref: row is always fresh; rollup/custom fields come from the KV cache (PROJ-863)', async () => {
    const { projectId, slug, token } = await seedProjectFixture()
    const createRes = await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        {
          Authorization: `Bearer ${token}`,
          'X-Workspace-Slug': slug,
          'Content-Type': 'application/json',
        },
        JSON.stringify({ projectId, title: 'Cache me by ref' }),
      ),
    )
    const { id, number } = await readNativeJson(createRes, Schema.Struct({ id: Schema.String, number: Schema.Number }))
    const ref = `PROJ-${number}`

    // First GET by ref populates KV cache
    const first = await fetchNativeApi(`http://localhost/api/issues/${ref}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Workspace-Slug': slug,
        'Content-Type': 'application/json',
      },
    })
    const firstIssue = await readNativeJson(first, Schema.Struct({ title: Schema.String }))

    expect(firstIssue.title).toBe('Cache me by ref')

    // Change the row AND add a child behind the service's back: the row is re-read
    // (fresh title), the rollup comes from the cache (child not counted yet).
    await env.DB.prepare("UPDATE issues SET title = 'D1 was read' WHERE id = ?").bind(id).run()
    await env.DB.prepare(
      `INSERT INTO issues (id, workspace_id, project_id, number, title, status, priority, labels,
			   parent_id, created_by_id, created_at, updated_at)
			 SELECT ?, workspace_id, project_id, number + 1000, 'sneaky child', 'todo', 'none', '[]',
			   id, created_by_id, created_at, updated_at FROM issues WHERE id = ?`,
    )
      .bind(await runTestEffect(fixtureUuid), id)
      .run()

    // Second GET by ref should return the cached value, not the corrupted D1 row
    const second = await fetchNativeApi(`http://localhost/api/issues/${ref}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Workspace-Slug': slug,
        'Content-Type': 'application/json',
      },
    })
    const secondIssue = await readNativeJson(
      second,
      Schema.Struct({ rollup: Schema.Struct({ total: Schema.Number }), title: Schema.String }),
    )

    expect(secondIssue.title).toBe('D1 was read')
    expect(secondIssue.rollup.total).toBe(0)
  })
})

describe('covers MCP endpoint', () => {
  test('covers MCP and REST cursor field names when another issue page exists (PROJ-891)', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedScenarioFixture()
    const headers = authHeaders(token, slug)
    await seedIssue(workspaceId, projectId, userId, { title: 'Earlier issue', createdAt: 1 })
    await seedIssue(workspaceId, projectId, userId, { title: 'Later issue', createdAt: 2 })
    const mcpRes = await callMcpTool(workspaceId, { arguments: { limit: 1 }, name: 'list_issues' }, headers)
    const mcpData = parseNativeMcpText(mcpRes.result.content[0].text, IssuePageResponse)

    const restRes = await fetchNativeApi('http://localhost/api/issues?limit=1', { headers })
    const restData = await readNativeJson(restRes, IssuePageResponse)

    expect([mcpData.items.length, Predicate.isString(mcpData.next), 'nextCursor' in mcpData]).toStrictEqual([
      1,
      true,
      false,
    ])
    expect([restData.items.length, Predicate.isString(restData.nextCursor), 'next' in restData]).toStrictEqual([
      1,
      true,
      false,
    ])
  })

  test('covers MCP get_issue by ref returns issue', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    // Create via MCP; project key is 'PROJ', first issue = PROJ-1
    await mcpCall(workspaceId, { name: 'create_issue', arguments: { projectId, title: 'Ref via MCP' } }, headers)

    const res = await callMcpTool(workspaceId, { arguments: { ref: 'PROJ-1' }, name: 'get_issue' }, headers)
    const issue = parseNativeMcpText(res.result.content[0].text, Schema.Struct({ title: Schema.String }))

    expect(issue.title).toBe('Ref via MCP')
  })

  test('covers MCP get_issue for unknown id returns error', async () => {
    const { headers, workspaceId } = await seedTestData()
    const res = await mcpCall(
      workspaceId,
      { name: 'get_issue', arguments: { id: await runTestEffect(fixtureUuid) } },
      headers,
    )
    const err = toolError(res)

    expect(err?.code).toBe('not_found')
    expect(err?.message).toMatch(/not found/iu)
  })
})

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
})

describe('covers PROJ-931 — compact MCP responses (continued)', () => {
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
