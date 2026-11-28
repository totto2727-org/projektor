import { Schema } from 'effect'
import { describe, expect, test, beforeAll, beforeEach } from 'vite-plus/test'

import { toolError, authHeaders, seedFixture } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import {
  parseNativeMcpText,
  IdResponse,
  JsonListResponse,
  readNativeJson,
  ItemsResponse,
  SlugResponse,
  IdAndSlugResponse,
} from '#api/test/response-json.ts'
import { currentEpochSeconds } from '#contracts/time.ts'

import { seedTestData, mcpCall, callMcpTool } from './endpoint-fixture.ts'
import { raiseResponseRateLimit, seedResponseContext, CursorPage, tool } from './response-shaping-scenario-fixture.ts'
import type { ResponseShapingTestContext } from './response-shaping-scenario-fixture.ts'

const WikiSectionResult = Schema.Struct({ contentTruncated: Schema.optional(Schema.Boolean) })
const seedWikiSubtree = async function seedWikiSubtree(name: string): Promise<{
  ownerHeaders: ReturnType<typeof authHeaders>
  workspaceId: string
  parent: typeof IdAndSlugResponse.Type
  child: typeof SlugResponse.Type
}> {
  await seedTestData()
  const owner = await seedFixture({ role: 'owner' })
  const ownerHeaders = authHeaders(owner.token, owner.workspace.slug)

  const parentRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', title: `MCP ${name} Parent` }),
    headers: ownerHeaders,
    method: 'POST',
  })
  const parent = await readNativeJson(parentRes, IdAndSlugResponse)

  const childRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', parentId: parent.id, title: `MCP ${name} Child` }),
    headers: ownerHeaders,
    method: 'POST',
  })
  const child = await readNativeJson(childRes, SlugResponse)
  return { ownerHeaders, workspaceId: owner.workspace.id, parent, child }
}

const seedRevisionPage = async function seedRevisionPage(
  title: string,
  content: string,
): Promise<{ headers: Awaited<ReturnType<typeof seedTestData>>['headers']; workspaceId: string; id: string }> {
  const { headers, workspaceId } = await seedTestData()
  const response = await callMcpTool(workspaceId, { name: 'create_wiki_page', arguments: { title, content } }, headers)
  const { id } = parseNativeMcpText(response.result.content[0].text, IdResponse)
  return { headers, workspaceId, id }
}

describe('covers MCP endpoint', () => {
  test('covers MCP update_wiki_page by id creates a revision when content changes', async () => {
    const { headers, workspaceId, id } = await seedRevisionPage('Rev Test', 'v1')

    await mcpCall(workspaceId, { name: 'update_wiki_page', arguments: { id, content: 'v2' } }, headers)

    const revRes = await fetchNativeApi(`http://localhost/api/wiki/rev-test/revisions`, {
      headers,
    })
    const revisions = await readNativeJson(revRes, JsonListResponse)
    expect(revisions).toHaveLength(1)
  })

  test('covers MCP update_wiki_page title-only update does not create a revision', async () => {
    const { headers, workspaceId, id } = await seedRevisionPage('Title Only', 'body')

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

  test('covers MCP delete_wiki_page cascade=true removes the page and its subtree (PROJ-238)', async () => {
    const { ownerHeaders, workspaceId, parent, child } = await seedWikiSubtree('Cascade')

    const delRes = await callMcpTool(
      workspaceId,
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
    const { ownerHeaders, workspaceId, parent, child } = await seedWikiSubtree('Promote')

    await mcpCall(workspaceId, { name: 'delete_wiki_page', arguments: { slug: parent.slug } }, ownerHeaders)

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
describe('covers PROJ-891: MCP tools', () => {
  beforeAll(raiseResponseRateLimit)

  beforeEach<ResponseShapingTestContext>(seedResponseContext)

  test<ResponseShapingTestContext>('list_wiki_changes: no changes means no `next`; an empty cursor does not replay from the epoch', async ({
    fixture,
  }) => {
    await tool(fixture, { arguments: { content: 'x', title: 'Some Page' }, name: 'create_wiki_page' }, Schema.Unknown)
    const future = currentEpochSeconds() + 3600
    const none = await tool(
      fixture,
      {
        arguments: {
          since: future,
        },
        name: 'list_wiki_changes',
      },
      CursorPage,
    )
    expect(none.items).toStrictEqual([])
    expect(none).not.toHaveProperty('next')

    const empty = await tool(
      fixture,
      {
        arguments: { cursor: '', since: future },
        name: 'list_wiki_changes',
      },
      ItemsResponse,
    )
    expect(empty.items).toStrictEqual([])
  })

  test<ResponseShapingTestContext>('list_wiki_changes: `next` advances when the batch had changes, and a section read is flagged partial', async ({
    fixture,
  }) => {
    const result = await tool(
      fixture,
      {
        arguments: { content: '# A\nalpha\n## B\nbeta\n', title: 'Sect Page' },
        name: 'create_wiki_page',
      },
      SlugResponse,
    )
    const { slug } = result
    const changes = await tool(
      fixture,
      {
        arguments: {
          since: 0,
        },
        name: 'list_wiki_changes',
      },
      CursorPage,
    )
    expect(changes.items.length).toBeGreaterThan(0)
    expect(changes.next).toBeTypeOf('string')
    const sec = await tool(fixture, { arguments: { section: 'B', slug }, name: 'get_wiki_page' }, WikiSectionResult)
    expect(sec.contentTruncated).toBe(true)
  })
})
