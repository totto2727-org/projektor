import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedFixture } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { IdAndSlugResponse, SlugResponse, readNativeJson } from '#api/test/response-json.ts'

import { seedTestData, mcpCall, callMcpTool } from './endpoint-fixture.ts'

describe('covers MCP endpoint', () => {
  test('covers MCP delete_wiki_page cascade=true removes the page and its subtree (PROJ-238)', async () => {
    await seedTestData()
    const owner = await seedFixture({ role: 'owner' })
    const ownerHeaders = authHeaders(owner.token, owner.workspace.slug)

    const parentRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: '', title: 'MCP Cascade Parent' }),
      headers: ownerHeaders,
      method: 'POST',
    })
    const parent = await readNativeJson(parentRes, IdAndSlugResponse)

    const childRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: '', parentId: parent.id, title: 'MCP Cascade Child' }),
      headers: ownerHeaders,
      method: 'POST',
    })
    const child = await readNativeJson(childRes, SlugResponse)

    const delRes = await callMcpTool(
      owner.workspace.id,
      { name: 'delete_wiki_page', arguments: { slug: parent.slug, cascade: true } },
      ownerHeaders,
    )
    expect(JSON.parse(delRes.result.content[0].text)).toStrictEqual({
      deletedCount: 2,
      linkedByCount: 0,
      ok: true,
    })

    const childRes2 = await fetchNativeApi(`http://localhost/api/wiki/${child.slug}`, {
      headers: ownerHeaders,
    })
    expect(childRes2.status).toBe(404)
  })

  test('covers MCP delete_wiki_page default promotes children instead of deleting them', async () => {
    await seedTestData()
    const owner = await seedFixture({ role: 'owner' })
    const ownerHeaders = authHeaders(owner.token, owner.workspace.slug)

    const parentRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: '', title: 'MCP Promote Parent' }),
      headers: ownerHeaders,
      method: 'POST',
    })
    const parent = await readNativeJson(parentRes, IdAndSlugResponse)

    const childRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: '', parentId: parent.id, title: 'MCP Promote Child' }),
      headers: ownerHeaders,
      method: 'POST',
    })
    const child = await readNativeJson(childRes, SlugResponse)

    await mcpCall(owner.workspace.id, { name: 'delete_wiki_page', arguments: { slug: parent.slug } }, ownerHeaders)

    const childRes2 = await fetchNativeApi(`http://localhost/api/wiki/${child.slug}`, {
      headers: ownerHeaders,
    })
    expect(childRes2.status).toBe(200)
    const childPage = await readNativeJson(
      childRes2,
      Schema.Struct({ parent_id: Schema.Union([Schema.String, Schema.Null]) }),
    )
    expect(childPage.parent_id).toBeNull()
  })
})
