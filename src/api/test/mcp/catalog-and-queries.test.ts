import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { TitleItemsResponse, parseNativeMcpText, readNativeJson } from '#api/test/response-json.ts'

import { seedTestData, mcpFetch, mcpCall, listResult, callMcpTool, IssuePageResponse } from './endpoint-fixture.ts'

describe('covers MCP endpoint', () => {
  test('tools/list responses differ by query string back to back, same path (PROJ-717)', async () => {
    const { headers, workspaceId } = await seedTestData()
    const filteredResponse = await mcpFetch(
      { workspaceId, headers },
      { method: 'tools/list', params: {} },
      '?domains=issues',
    )
    const filtered = await readNativeJson(filteredResponse, listResult)
    const unfilteredResponse = await mcpFetch({ workspaceId, headers }, { method: 'tools/list', params: {} })
    const unfiltered = await readNativeJson(unfilteredResponse, listResult)
    expect(filtered.result.tools.length).toBeLessThan(unfiltered.result.tools.length)
  })

  test('tools/list returns core tools', async () => {
    const { headers, workspaceId } = await seedTestData()
    const resResponse = await mcpFetch({ workspaceId, headers }, { method: 'tools/list', params: {} })
    const res = await readNativeJson(resResponse, listResult)
    const names = res.result.tools.map((tool) => tool.name)
    expect(names).toContain('list_issues')
    expect(names).toContain('create_issue')
    expect(names).toContain('search_wiki')
    expect(names).toContain('get_wiki_page')
  })

  test('tools/call list_issues returns empty page initially', async () => {
    const { headers, workspaceId } = await seedTestData()
    const res = await callMcpTool(workspaceId, { arguments: {}, name: 'list_issues' }, headers)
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

    const listRes = await callMcpTool(workspaceId, { arguments: {}, name: 'list_issues' }, headers)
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
