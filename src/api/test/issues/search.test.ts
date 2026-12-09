import { describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { authHeaders, seedFixture, seedProject } from '#api/test/helpers.ts'
import {
  seedTestData,
  mcpFetch,
  mcpCall,
  listResult,
  callMcpTool,
  IssuePageResponse,
} from '#api/test/mcp/endpoint-fixture.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import {
  TitleListResponse,
  readNativeJson,
  JsonListResponse,
  TitleItemsResponse,
  parseNativeMcpText,
} from '#api/test/response-json.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

type SearchFixture = Pick<Awaited<ReturnType<typeof seedScenarioFixture>>, 'projectId' | 'slug' | 'token'>
const indexIssue = async function indexIssue(
  { projectId, slug, token }: SearchFixture,
  issue: { title: string; body?: string },
): Promise<Response> {
  return fetchNativeApi(
    'http://localhost/api/issues',
    requestOptionsWithBody('POST', authHeaders(token, slug), JSON.stringify({ ...issue, projectId })),
  )
}
const searchIssues = async function searchIssues({ slug, token }: SearchFixture, query: string): Promise<Response> {
  return fetchNativeApi(`http://localhost/api/issues/search?q=${query}`, { headers: authHeaders(token, slug) })
}

describe('issues API', () => {
  test('handles GET /api/issues/search finds issues by title keyword', async () => {
    const fixture = await seedScenarioFixture()
    await indexIssue(fixture, { body: 'Login fails on Safari', title: 'Authentication bug' })
    await indexIssue(fixture, { body: 'Slow query on dashboard', title: 'Performance regression' })

    const res = await searchIssues(fixture, 'Authentication')

    expect(res.status).toBe(200)

    const results = await readNativeJson(res, TitleListResponse)

    expect(results).toHaveLength(1)
    expect(results[0].title).toBe('Authentication bug')
  })

  test('handles GET /api/issues/search finds issues by body keyword', async () => {
    const fixture = await seedScenarioFixture()
    await indexIssue(fixture, { body: 'Contains wrangler reference', title: 'Some issue' })
    await indexIssue(fixture, { body: 'Unrelated content', title: 'Other issue' })

    const res = await searchIssues(fixture, 'wrangler')
    const results = await readNativeJson(res, TitleListResponse)

    expect(results).toHaveLength(1)
    expect(results[0].title).toBe('Some issue')
  })

  test('handles GET /api/issues/search respects workspace scoping', async () => {
    const fixture = await seedScenarioFixture()
    await indexIssue(fixture, { body: 'unique-sentinel', title: 'Workspace A issue' })

    const other = await seedFixture()
    const otherProject = await seedProject(other.workspace.id, 'OTH')
    await indexIssue(
      { token: other.token, slug: other.workspace.slug, projectId: otherProject.id },
      { body: 'unique-sentinel', title: 'Workspace B issue' },
    )

    const res = await searchIssues(fixture, 'unique-sentinel')
    const results = await readNativeJson(res, TitleListResponse)

    expect(results).toHaveLength(1)
    expect(results[0].title).toBe('Workspace A issue')
  })

  test('handles GET /api/issues/search FTS workspace isolation prevents cross-tenant results', async () => {
    const fixture = await seedScenarioFixture()
    // Seed an issue in the primary workspace
    await indexIssue(fixture, { body: '', title: 'Primary workspace fts-sentinel' })

    // Seed the same term in a completely separate workspace
    const other = await seedFixture()
    const otherProject = await seedProject(other.workspace.id, 'OTH')
    await indexIssue(
      { token: other.token, slug: other.workspace.slug, projectId: otherProject.id },
      { body: '', title: 'Other workspace fts-sentinel' },
    )

    // Search from the primary workspace must not see the other workspace's issue
    const res = await searchIssues(fixture, 'fts-sentinel')
    const results = await readNativeJson(res, TitleListResponse)

    expect(results).toHaveLength(1)
    expect(results[0].title).toBe('Primary workspace fts-sentinel')
  })

  test('handles GET /api/issues/search returns empty results for whitespace-only query', async () => {
    const fixture = await seedScenarioFixture()
    await indexIssue(fixture, { title: 'Noise issue' })
    const res = await searchIssues(fixture, '+++')

    expect(res.status).toBe(200)

    const results = await readNativeJson(res, JsonListResponse)

    expect(results).toHaveLength(0)
  })

  test('handles GET /api/issues/search returns empty results for punctuation-only query', async () => {
    const fixture = await seedScenarioFixture()
    await indexIssue(fixture, { title: 'Noise issue' })
    const res = await searchIssues(fixture, '!!!')

    expect(res.status).toBe(200)

    const results = await readNativeJson(res, JsonListResponse)

    expect(results).toHaveLength(0)
  })
})

describe('covers MCP endpoint', () => {
  test('tools/list responses differ by query string back to back, same path (PROJ-717)', async () => {
    const { headers, workspaceId } = await seedTestData()
    const filteredResponse = await mcpFetch(
      { workspaceId, headers },
      { method: 'tools/list', params: undefined },
      '?domains=issues',
    )
    const filtered = await readNativeJson(filteredResponse, listResult)
    const unfilteredResponse = await mcpFetch({ workspaceId, headers }, { method: 'tools/list', params: undefined })
    const unfiltered = await readNativeJson(unfilteredResponse, listResult)

    expect(filtered.result.tools.length).toBeLessThan(unfiltered.result.tools.length)
  })

  test('tools/list returns core tools', async () => {
    const { headers, workspaceId } = await seedTestData()
    const resResponse = await mcpFetch({ workspaceId, headers }, { method: 'tools/list', params: undefined })
    const res = await readNativeJson(resResponse, listResult)
    const names = res.result.tools.map((tool) => tool.name)

    expect(names).toContain('list_issues')
    expect(names).toContain('create_issue')
    expect(names).toContain('search_wiki')
    expect(names).toContain('get_wiki_page')
  })

  test('tools/call list_issues returns empty page initially', async () => {
    const { headers, workspaceId } = await seedTestData()
    const res = await callMcpTool(workspaceId, { name: 'list_issues' }, headers)
    const data = parseNativeMcpText(res.result.content[0].text, IssuePageResponse)

    expect(Array.isArray(data.items)).toBe(true)
    expect(data.items).toHaveLength(0)
    expect(data.next).toBeUndefined()
  })

  test('tools/call create_issue then list_issues returns it', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    await mcpCall(
      workspaceId,
      { name: 'create_issue', arguments: { projectId, title: 'MCP-created issue', priority: 'high' } },
      headers,
    )

    const listRes = await callMcpTool(workspaceId, { name: 'list_issues' }, headers)
    const data = parseNativeMcpText(listRes.result.content[0].text, IssuePageResponse)

    expect(data.items).toHaveLength(1)
    expect(data.items[0]).toHaveProperty('title', 'MCP-created issue')
    expect(data.items[0]).toHaveProperty('priority', 'high')
  })

  test('tools/call search_wiki finds pages', async () => {
    const { headers, workspaceId } = await seedTestData()
    await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        headers,
        JSON.stringify({ content: 'How to use the MCP endpoint', title: 'MCP Docs' }),
      ),
    )

    const res = await callMcpTool(workspaceId, { arguments: { query: 'MCP endpoint' }, name: 'search_wiki' }, headers)
    const results = parseNativeMcpText(res.result.content[0].text, TitleItemsResponse).items

    expect(results.length).toBeGreaterThan(0)
    expect(results[0].title).toBe('MCP Docs')
  })

  test('tools/call get_wiki_page retrieves a page', async () => {
    const { headers, workspaceId } = await seedTestData()
    await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody('POST', headers, JSON.stringify({ content: '## Steps', title: 'Runbook' })),
    )

    const res = await callMcpTool(workspaceId, { arguments: { slug: 'runbook' }, name: 'get_wiki_page' }, headers)
    const page = parseNativeMcpText(
      res.result.content[0].text,
      Schema.Struct({ content: Schema.String, title: Schema.String }),
    )

    expect(page.title).toBe('Runbook')
    expect(page.content).toBe('## Steps')
  })
})
