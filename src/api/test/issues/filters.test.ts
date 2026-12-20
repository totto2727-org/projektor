import { describe, expect, test, assert } from '@effect/vitest'
import { Schema, Iterable } from 'effect'

import {
  authHeaders,
  seedIssue,
  seedProject,
  seedTaskStatus,
  seedTaskType,
  seedMember,
  seedUser,
} from '#api/test/helpers.ts'
import { fetchNativeApi, nativeMcpRequest } from '#api/test/native-fetch.ts'
import {
  JsonRecordResponse,
  TitleItemsResponse,
  parseNativeMcpText,
  IdResponse,
  readNativeJson,
  readNativeMcpResultText,
} from '#api/test/response-json.ts'
import { ListIssuesSchema } from '#contracts/inputs/issues.ts'

import { seedScenarioFixture, seedOwnerMcpFixture, seedIssueRollupFixture } from './scenario-fixture.ts'

describe('issues API', () => {
  test('filters by multiple statusIds (OR)', async () => {
    const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
    const s1 = await seedTaskStatus(workspaceId, { category: 'todo', key: 'todo', name: 'Todo' })
    const s2 = await seedTaskStatus(workspaceId, { category: 'done', key: 'done', name: 'Done' })
    const s3 = await seedTaskStatus(workspaceId, {
      category: 'in_progress',
      key: 'in_progress',
      name: 'In Progress',
    })

    await seedIssue(workspaceId, projectId, userId, {
      statusId: s1.id,
      title: 'Todo item',
    })
    await seedIssue(workspaceId, projectId, userId, {
      statusId: s2.id,
      title: 'Done item',
    })
    await seedIssue(workspaceId, projectId, userId, {
      statusId: s3.id,
      title: 'In progress item',
    })

    const { page } = await listIssues(`http://localhost/api/issues?statusIds=${s1.id},${s2.id}`)

    expect(page.items).toHaveLength(2)

    const titles = (page.items as { title: string }[]).map((issue) => issue.title).toSorted()

    expect(titles).toStrictEqual(['Done item', 'Todo item'])
  })

  test('filters by multiple priorities (OR)', async () => {
    const { listIssues, projectId, slug, token } = await seedScenarioFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ priority: 'urgent', projectId, title: 'Urgent issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ priority: 'high', projectId, title: 'High issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ priority: 'low', projectId, title: 'Low issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page } = await listIssues('http://localhost/api/issues?priorities=urgent,high')

    expect(page.items).toHaveLength(2)

    const titles = (page.items as { title: string }[]).map((issue) => issue.title).toSorted()

    expect(titles).toStrictEqual(['High issue', 'Urgent issue'])
  })

  test('filters by projectId', async () => {
    const { listIssues, projectId, slug, token, workspaceId } = await seedScenarioFixture()
    const project2 = await seedProject(workspaceId)

    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Project 1 issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId: project2.id, title: 'Project 2 issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page } = await listIssues(`http://localhost/api/issues?project=${project2.id}`)

    expect(page.items).toHaveLength(1)
    expect((page.items[0] as { title: string }).title).toBe('Project 2 issue')
  })
})

describe('issues MCP — typeId', () => {
  test('covers MCP list_issues typeId filter returns only matching issues', async () => {
    const { mcpCall, projectId, workspaceId } = await seedOwnerMcpFixture()
    const { id: bugTypeId } = await seedTaskType(workspaceId, { key: 'bug', name: 'Bug' })
    const { id: storyTypeId } = await seedTaskType(workspaceId, { key: 'story', name: 'Story' })

    await mcpCall({
      arguments: { projectId, title: 'Bug issue', typeId: bugTypeId },
      name: 'create_issue',
    })
    await mcpCall({
      arguments: { projectId, title: 'Story issue', typeId: storyTypeId },
      name: 'create_issue',
    })
    await mcpCall({ arguments: { projectId, title: 'Untyped issue' }, name: 'create_issue' })

    const listResp = await mcpCall({ arguments: { typeId: bugTypeId }, name: 'list_issues' })

    expect(listResp.error).toBeUndefined()

    const page = parseNativeMcpText(readNativeMcpResultText(listResp.result), TitleItemsResponse)

    expect(page.items).toHaveLength(1)
    expect(page.items[0].title).toBe('Bug issue')
  })
})

describe('issues MCP — list_issues filter parity (PROJ-243)', () => {
  test('advertises all ListIssuesSchema optional filter keys in its inputSchema', async () => {
    expect.hasAssertions()

    const { slug, token, workspaceId } = await seedOwnerMcpFixture()
    const res = await fetchNativeApi(
      `http://localhost/mcp/${workspaceId}`,
      nativeMcpRequest('tools/list', undefined, { ...authHeaders(token, slug), 'Content-Type': 'application/json' }),
    )
    const inputSchema = Schema.Struct({
      type: Schema.Literal('object'),
      properties: Schema.optional(JsonRecordResponse),
    })
    const catalogTool = Schema.Struct({ name: Schema.String, inputSchema })
    const result = Schema.Struct({ tools: Schema.Array(catalogTool) })
    const bodyShape = Schema.Struct({ result })
    const body = await readNativeJson(res, bodyShape)
    const listIssuesTool = body.result.tools.find((tool) => tool.name === 'list_issues')
    const properties = listIssuesTool?.inputSchema.properties
    assert.isDefined(properties)
    const advertised = Object.keys(properties)
    Iterable.forEach(Object.keys(ListIssuesSchema.fields), (key) => {
      expect(advertised).toContain(key)
    })
  })

  test('respects the noParent filter', async () => {
    const { mcpCall, projectId } = await seedOwnerMcpFixture()
    const parentResp = await mcpCall({
      arguments: { projectId, title: 'Parent issue' },
      name: 'create_issue',
    })
    const { id: parentId } = parseNativeMcpText(readNativeMcpResultText(parentResp.result), IdResponse)
    await mcpCall({
      arguments: { parentId, projectId, title: 'Child issue' },
      name: 'create_issue',
    })

    const listResp = await mcpCall({ arguments: { noParent: true }, name: 'list_issues' })

    expect(listResp.error).toBeUndefined()

    const page = parseNativeMcpText(readNativeMcpResultText(listResp.result), TitleItemsResponse)

    expect(page.items).toHaveLength(1)
    expect(page.items[0].title).toBe('Parent issue')
  })
})

describe('issues API — includeRollups/includeBody/assignee=me (perf sweep)', () => {
  // PROJ-442
  test('list items omit body by default; includeBody=1 restores it', async () => {
    const { listIssues, projectId, slug, token } = await seedIssueRollupFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ body: 'Some body text', projectId, title: 'Has a body' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page: defaultPage } = await listIssues('http://localhost/api/issues')

    expect(defaultPage.items).toHaveLength(1)
    expect('body' in defaultPage.items[0]).toBe(false)

    const { page: withBody } = await listIssues('http://localhost/api/issues?includeBody=1')

    expect(withBody.items[0].body).toBe('Some body text')
  })

  // PROJ-444
  test("assignee=me returns the calling user's issues", async () => {
    const { listIssues, projectId, slug, token, userId } = await seedIssueRollupFixture()
    const other = await seedUser('me-filter-other@example.com')
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ assigneeId: userId, projectId, title: 'Assigned to me' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Assigned to someone else', assigneeId: other.id }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page } = await listIssues('http://localhost/api/issues?assignee=me')

    expect(page.items).toHaveLength(1)
    expect(page.items[0].title).toBe('Assigned to me')
  })

  test('assignee filter still accepts a literal user id', async () => {
    const { listIssues, projectId, slug, token, workspaceId } = await seedIssueRollupFixture()
    const other = await seedUser('literal-id-filter@example.com')
    await seedMember(workspaceId, other.id)
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Assigned to other', assigneeId: other.id }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page } = await listIssues(`http://localhost/api/issues?assignee=${other.id}`)

    expect(page.items).toHaveLength(1)
    expect(page.items[0].title).toBe('Assigned to other')
  })
})
