import { describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedMember, seedUser, seedTaskType } from './helpers.ts'
import { seedScenarioFixture, seedOwnerMcpFixture } from './issues/scenario-fixture.ts'
import { seedTestData, mcpCall as callEndpoint, callMcpTool, IssuePageResponse } from './mcp/endpoint-fixture.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { IdResponse, readNativeJson, parseNativeMcpText, readNativeMcpResultText } from './response-json.ts'

const expectOmittedIssueFields = async function expectOmittedIssueFields(
  id: string,
  headers: ReturnType<typeof authHeaders>,
): Promise<void> {
  const absent = await env.DB.prepare(
    'SELECT id FROM issues WHERE id = ? AND assignee_id IS NULL AND parent_id IS NULL AND type_id IS NULL AND ready_at IS NULL',
  )
    .bind(id)
    .first('id')

  expect(absent).toBe(id)

  const issue = await fetchNativeApi(`http://localhost/api/issues/${id}`, { headers })

  expect(issue.status).toBe(200)

  const response = Schema.Struct({
    id: Schema.String,
    assignee_id: Schema.optionalKey(Schema.String),
    parent_id: Schema.optionalKey(Schema.String),
    type_id: Schema.optionalKey(Schema.String),
  })
  const body = await readNativeJson(issue, response)

  expect(body.id).toBe(id)
  expect(['assignee_id', 'parent_id', 'type_id'].filter((key) => Object.hasOwn(body, key))).toStrictEqual([])
}

describe('issues API', () => {
  test('handles GET /api/issues returns empty list initially', async () => {
    const { listIssues } = await seedScenarioFixture()
    const { res, page } = await listIssues()

    expect(res.status).toBe(200)
    expect(Array.isArray(page.items)).toBe(true)
    expect(page.items).toHaveLength(0)
    expect(page).not.toHaveProperty('nextCursor')
  })

  test('stores missing issue references as SQL NULL and omits them from GET', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const headers = authHeaders(token, slug)
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ priority: 'high', projectId, title: 'First issue' }),
      headers,
      method: 'POST',
    })

    expect(res.status).toBe(201)

    const { id } = await readNativeJson(res, IdResponse)

    expect(id).toMatch(/./su)

    await expectOmittedIssueFields(id, headers)
  })

  /*
   * PROJ-396: author_kind is stamped from the authenticated principal type, not a
   * caller-supplied field — same convention as issue_comments.author_kind (PROJ-328).
   * Tests authenticate over Bearer tokens (see authHeaders), same as agents.
   */
  test('stamps author_kind from the auth transport, not a caller-supplied field', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Author kind test' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(201)

    const body = await readNativeJson(res, IdResponse)

    const row = await env.DB.prepare('SELECT author_kind FROM issues WHERE id = ?')
      .bind(body.id)
      .first<{ author_kind: string | null }>()

    expect(row?.author_kind).toBe('agent')
  })

  test('covers PROJ-712: rejects an unrecognized field (e.g. a spoofed authorKind) instead of silently ignoring it', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ authorKind: 'human', projectId, title: 'Author kind test' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(400)
  })

  test('handles POST then GET returns the created issue', async () => {
    const { listIssues, projectId, slug, token } = await seedScenarioFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Visible issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page } = await listIssues()

    expect(page.items).toHaveLength(1)
    expect(page.items[0].title).toBe('Visible issue')
  })

  test('exposes a resolvable url on list items and single-issue fetches (PROJ-307)', async () => {
    const { listIssues, projectId, slug, token } = await seedScenarioFixture()
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Wiki full-text search' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const created = await readNativeJson(createRes, Schema.Struct({ id: Schema.String, number: Schema.Number }))

    const { page } = await listIssues()

    expect(page.items[0].url).toBe(`/projects/PROJ/issues/${created.number}/wiki-full-text-search`)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${created.id}`, {
      headers: authHeaders(token, slug),
    })
    const fetched = await readNativeJson(getRes, Schema.Struct({ url: Schema.String }))

    expect(fetched.url).toBe(`/projects/PROJ/issues/${created.number}/wiki-full-text-search`)
  })
})

describe('covers MCP endpoint', () => {
  // --- Issues: REST/MCP parity tests ---

  test('covers MCP create_issue with assigneeId and labels persists them', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const assignee = await seedUser('mcp-assignee@example.com')
    await seedMember(workspaceId, assignee.id)

    const createRes = await callMcpTool(
      workspaceId,
      {
        name: 'create_issue',
        arguments: {
          projectId,
          title: 'With assignee',
          assigneeId: assignee.id,
          labels: ['mcp', 'test'],
        },
      },
      headers,
    )
    const created = parseNativeMcpText(createRes.result.content[0].text, IdResponse)

    expect(isNonEmptyText(created.id)).toBe(true)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${created.id}`, { headers })
    const issue = await readNativeJson(getRes, Schema.Struct({ assignee_id: Schema.String, labels: Schema.String }))

    expect(issue.assignee_id).toBe(assignee.id)
    expect(JSON.parse(issue.labels)).toStrictEqual(['mcp', 'test'])
  })

  test('covers MCP update_issue with assigneeId and labels updates them', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const assignee = await seedUser('mcp-upd-assignee@example.com')
    await seedMember(workspaceId, assignee.id)

    const createRes = await callMcpTool(
      workspaceId,
      { name: 'create_issue', arguments: { projectId, title: 'Before update' } },
      headers,
    )
    const { id } = parseNativeMcpText(createRes.result.content[0].text, IdResponse)

    await callEndpoint(
      workspaceId,
      { name: 'update_issue', arguments: { id, assigneeId: assignee.id, labels: ['updated'] } },
      headers,
    )

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, { headers })
    const issue = await readNativeJson(getRes, Schema.Struct({ assignee_id: Schema.String, labels: Schema.String }))

    expect(issue.assignee_id).toBe(assignee.id)
    expect(JSON.parse(issue.labels)).toStrictEqual(['updated'])
  })

  test('covers MCP list_issues with assignee filter returns same subset as REST', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const assignee = await seedUser('mcp-list-assignee@example.com')
    await seedMember(workspaceId, assignee.id)

    // Create two issues; only one assigned
    await callEndpoint(workspaceId, { name: 'create_issue', arguments: { projectId, title: 'Unassigned' } }, headers)
    await callEndpoint(
      workspaceId,
      { name: 'create_issue', arguments: { projectId, title: 'Assigned', assigneeId: assignee.id } },
      headers,
    )

    // MCP filter
    const mcpRes = await callMcpTool(
      workspaceId,
      { name: 'list_issues', arguments: { assignee: assignee.id } },
      headers,
    )
    const mcpData = parseNativeMcpText(mcpRes.result.content[0].text, IssuePageResponse)

    expect(mcpData.items).toHaveLength(1)
    expect(mcpData.items[0]).toHaveProperty('title', 'Assigned')

    // REST filter — same result
    const restRes = await fetchNativeApi(`http://localhost/api/issues?assignee=${assignee.id}`, {
      headers,
    })
    const restData = await readNativeJson(restRes, IssuePageResponse)

    expect(restData.items).toHaveLength(1)
    expect(restData.items[0]).toHaveProperty('title', 'Assigned')
  })
})

describe('issues MCP — typeId', () => {
  test('covers MCP create_issue with typeId persists the type', async () => {
    const { mcpCall, projectId, slug, token, workspaceId } = await seedOwnerMcpFixture()
    const { id: typeId } = await seedTaskType(workspaceId, { key: 'epic', name: 'Epic' })

    const createResp = await mcpCall({
      arguments: { projectId, title: 'Epic issue', typeId },
      name: 'create_issue',
    })

    expect(createResp.error).toBeUndefined()

    const { id } = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ type_id: Schema.String, type_key: Schema.String }))

    expect(issue.type_id).toBe(typeId)
    expect(issue.type_key).toBe('epic')
  })

  /*
   * Regression for PROJ-69: seeded default task types use 32-char hex hash IDs
   * (not dashed UUIDs). The typeId schema must accept them, or the seeded Epic
   * type can never be assigned to an issue.
   */
  test('covers MCP create_issue accepts a seeded-style 32-hex (non-UUID) typeId', async () => {
    const { mcpCall, projectId, slug, token, workspaceId } = await seedOwnerMcpFixture()
    const hashId = 'ea3df70345804c3d26ebf139816cae8f'
    const { id: typeId } = await seedTaskType(workspaceId, {
      id: hashId,
      key: 'epic',
      name: 'Epic',
    })

    expect(typeId).toBe(hashId)

    const createResp = await mcpCall({
      arguments: { projectId, title: 'Epic via hash id', typeId },
      name: 'create_issue',
    })

    expect(createResp.error).toBeUndefined()

    const { id } = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ type_id: Schema.String }))

    expect(issue.type_id).toBe(hashId)
  })

  test('covers MCP update_issue sets typeId on an existing issue', async () => {
    const { mcpCall, projectId, slug, token, workspaceId } = await seedOwnerMcpFixture()
    const { id: typeId } = await seedTaskType(workspaceId, { key: 'story', name: 'Story' })

    const createResp = await mcpCall({
      arguments: { projectId, title: 'No type yet' },
      name: 'create_issue',
    })
    const { id } = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    const updateResp = await mcpCall({ arguments: { id, typeId }, name: 'update_issue' })

    expect(updateResp.error).toBeUndefined()

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ type_id: Schema.String }))

    expect(issue.type_id).toBe(typeId)
  })

  test('covers MCP update_issue explicitly clearing typeId', async () => {
    const { mcpCall, projectId, slug, token, workspaceId } = await seedOwnerMcpFixture()
    const { id: typeId } = await seedTaskType(workspaceId, { key: 'bug', name: 'Bug' })

    const createResp = await mcpCall({
      arguments: { projectId, title: 'Typed issue', typeId },
      name: 'create_issue',
    })
    const { id } = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    await mcpCall({ arguments: { id, clear: ['typeId'] }, name: 'update_issue' })

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ type_id: Schema.optionalKey(Schema.String) }))

    expect(issue).not.toHaveProperty('type_id')
  })
})
