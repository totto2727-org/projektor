import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { toolError } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { parseNativeMcpText, IdResponse, JsonListResponse, readNativeJson } from '#api/test/response-json.ts'

import { seedTestData, mcpCall, callMcpTool } from './endpoint-fixture.ts'

describe('covers MCP endpoint', () => {
  test('covers MCP update_wiki_page by id creates a revision when content changes', async () => {
    const { headers, workspaceId } = await seedTestData()
    const createRes = await callMcpTool(
      workspaceId,
      { arguments: { title: 'Rev Test', content: 'v1' }, name: 'create_wiki_page' },
      headers,
    )
    const { id } = parseNativeMcpText(createRes.result.content[0].text, IdResponse)

    await mcpCall(workspaceId, { name: 'update_wiki_page', arguments: { id, content: 'v2' } }, headers)

    const revRes = await fetchNativeApi(`http://localhost/api/wiki/rev-test/revisions`, {
      headers,
    })
    const revisions = await readNativeJson(revRes, JsonListResponse)
    expect(revisions).toHaveLength(1)
  })

  test('covers MCP update_wiki_page title-only update does not create a revision', async () => {
    const { headers, workspaceId } = await seedTestData()
    const createRes = await callMcpTool(
      workspaceId,
      { arguments: { title: 'Title Only', content: 'body' }, name: 'create_wiki_page' },
      headers,
    )
    const { id } = parseNativeMcpText(createRes.result.content[0].text, IdResponse)

    await mcpCall(workspaceId, { name: 'update_wiki_page', arguments: { id, title: 'New Title' } }, headers)

    const revRes = await fetchNativeApi('http://localhost/api/wiki/title-only/revisions', {
      headers,
    })
    const revisions = await readNativeJson(revRes, JsonListResponse)
    expect(revisions).toHaveLength(0)
  })

  test('covers MCP update_wiki_page by slug works', async () => {
    const { headers, workspaceId } = await seedTestData()
    await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody('POST', headers, JSON.stringify({ content: 'original', title: 'Slug Update' })),
    )

    await mcpCall(
      workspaceId,
      {
        arguments: { slug: 'slug-update', content: 'updated' },
        name: 'update_wiki_page',
      },
      headers,
    )

    const pageRes = await fetchNativeApi('http://localhost/api/wiki/slug-update', { headers })
    const page = await readNativeJson(pageRes, Schema.Struct({ content: Schema.String }))
    expect(page.content).toBe('updated')
  })

  test('covers MCP create_wiki_page with invalid title returns a validation tool error', async () => {
    const { headers, workspaceId } = await seedTestData()
    const res = await mcpCall(workspaceId, { arguments: { title: '' }, name: 'create_wiki_page' }, headers)
    expect('error' in (res as object)).toBe(false)
    expect(toolError(res)?.code).toBe('validation')
  })
})
