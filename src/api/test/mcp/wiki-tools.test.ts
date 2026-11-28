import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import {
  ItemsResponse,
  parseNativeMcpText,
  IdResponse,
  JsonListResponse,
  SlugResponse,
  readNativeJson,
} from '#api/test/response-json.ts'

import { seedTestData, callMcpTool } from './endpoint-fixture.ts'

const wikiExcerpt = Schema.Struct({ excerpt: Schema.String })
const wikiExcerpts = Schema.Struct({ items: Schema.Array(wikiExcerpt) })

describe('covers MCP endpoint', () => {
  // --- wiki parity tests ---

  test('covers MCP list_wiki_pages without parentId returns ALL pages', async () => {
    const { headers, workspaceId } = await seedTestData()
    const parentRes = await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody('POST', headers, JSON.stringify({ content: 'root', title: 'Parent' })),
    )
    const parent = await readNativeJson(parentRes, IdResponse)

    await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        headers,
        JSON.stringify({ content: 'child', parentId: parent.id, title: 'Child' }),
      ),
    )

    const res = await callMcpTool(workspaceId, { arguments: {}, name: 'list_wiki_pages' }, headers)
    const pages = parseNativeMcpText(res.result.content[0].text, JsonListResponse)
    expect(pages).toHaveLength(2)
  })

  test('covers MCP search_wiki with empty query returns []', async () => {
    const { headers, workspaceId } = await seedTestData()
    await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody('POST', headers, JSON.stringify({ content: 'content', title: 'Some Page' })),
    )

    const res = await callMcpTool(workspaceId, { arguments: { query: '' }, name: 'search_wiki' }, headers)
    const results = parseNativeMcpText(res.result.content[0].text, ItemsResponse)
    expect(results).toStrictEqual({ items: [] })
  })

  test('covers MCP search_wiki excerpt is at most 250 chars', async () => {
    const { headers, workspaceId } = await seedTestData()
    const longContent = 'z'.repeat(1000)
    await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody('POST', headers, JSON.stringify({ content: longContent, title: 'Verbose Page' })),
    )

    const res = await callMcpTool(workspaceId, { arguments: { query: 'Verbose' }, name: 'search_wiki' }, headers)
    const results = parseNativeMcpText(res.result.content[0].text, wikiExcerpts).items
    expect(results).toHaveLength(1)
    expect(results[0].excerpt.length).toBeLessThanOrEqual(250)
  })

  test('covers MCP create_wiki_page without slug auto-generates from title', async () => {
    const { headers, workspaceId } = await seedTestData()
    const res = await callMcpTool(
      workspaceId,
      { arguments: { title: 'Auto Slug Page', content: 'hi' }, name: 'create_wiki_page' },
      headers,
    )
    const created = parseNativeMcpText(res.result.content[0].text, SlugResponse)
    expect(created.slug).toBe('auto-slug-page')
  })
})
