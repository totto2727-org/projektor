import { Schema } from 'effect'
import { describe, expect, test, beforeAll, beforeEach } from 'vite-plus/test'

import { seedIssue, authHeaders, seedFixture, toolError } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import {
  ItemsResponse,
  parseNativeMcpText,
  IdResponse,
  JsonListResponse,
  SlugResponse,
  readNativeJson,
  MessageBodiesResponse,
} from '#api/test/response-json.ts'
import { runInOrder, runIndexedInOrder } from '#tests/run-effect.ts'

import { raiseCatalogRateLimit, rpc } from './arg-validation-scenario-fixture.ts'
import { seedTestData, callMcpTool } from './endpoint-fixture.ts'
import { raiseResponseRateLimit, seedResponseContext, CursorPage, tool } from './response-shaping-scenario-fixture.ts'
import type { ResponseShapingTestContext } from './response-shaping-scenario-fixture.ts'

const wikiExcerpt = Schema.Struct({ excerpt: Schema.String })

const wikiExcerpts = Schema.Struct({ items: Schema.Array(wikiExcerpt) })

const RequiredCursorPage = Schema.Struct({ ...ItemsResponse.fields, next: Schema.String })

const TruncatedPage = Schema.Struct({ ...ItemsResponse.fields, truncated: Schema.optional(Schema.Boolean) })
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
describe('covers PROJ-891: MCP tools', () => {
  beforeAll(raiseResponseRateLimit)

  beforeEach<ResponseShapingTestContext>(seedResponseContext)

  test<ResponseShapingTestContext>('list_comments and list_project_activity return {items}', async ({ fixture }) => {
    const issue = await seedIssue(fixture.workspaceId, fixture.projectId, fixture.userId, { title: 'Talky' })
    await tool(fixture, { arguments: { body: 'hi', issueId: issue.id }, name: 'add_comment' }, Schema.Unknown)
    const comments = await tool(
      fixture,
      {
        arguments: {
          issueId: issue.id,
        },
        name: 'list_comments',
      },
      MessageBodiesResponse,
    )
    expect(comments.items.map((item) => item.body)).toStrictEqual(['hi'])
    const activity = await tool(
      fixture,
      {
        arguments: {
          projectId: fixture.projectId,
        },
        name: 'list_project_activity',
      },
      ItemsResponse,
    )
    expect(Array.isArray(activity.items)).toBe(true)
  })

  test<ResponseShapingTestContext>('search_wiki and list_wiki_changes page with next/cursor', async ({ fixture }) => {
    await runInOrder(['Alpha Guide', 'Alpha Notes', 'Alpha Ideas'], async (pageTitle): Promise<void> => {
      await tool(
        fixture,
        { arguments: { content: 'alpha content', title: pageTitle }, name: 'create_wiki_page' },
        Schema.Unknown,
      )
    })
    const p1 = await tool(fixture, { arguments: { limit: 2, query: 'alpha' }, name: 'search_wiki' }, CursorPage)
    expect(p1.items).toHaveLength(2)
    expect(p1.next).toBe('2')
    const p2 = await tool(
      fixture,
      { arguments: { cursor: p1.next, limit: 2, query: 'alpha' }, name: 'search_wiki' },
      CursorPage,
    )
    expect([p2.items.length, p2.next]).toStrictEqual([1, undefined])

    const changes = await tool(fixture, { arguments: { since: 0 }, name: 'list_wiki_changes' }, RequiredCursorPage)
    expect(changes.items.length).toBeGreaterThanOrEqual(3)
    const again = await tool(fixture, { arguments: { cursor: changes.next }, name: 'list_wiki_changes' }, CursorPage)
    expect(again.items).toStrictEqual([])
  })

  test<ResponseShapingTestContext>('wiki_tree returns {items}', async ({ fixture }) => {
    await tool(fixture, { arguments: { content: 'x', title: 'Root' }, name: 'create_wiki_page' }, Schema.Unknown)
    const tree = await tool(fixture, { arguments: {}, name: 'wiki_tree' }, ItemsResponse)
    expect(tree.items.length).toBeGreaterThan(0)
  })

  test<ResponseShapingTestContext>('list_comments is never cut: every comment is returned', async ({ fixture }) => {
    const issue = await seedIssue(fixture.workspaceId, fixture.projectId, fixture.userId, { title: 'Chatty' })
    await runIndexedInOrder(30, async (index): Promise<void> => {
      await tool(
        fixture,
        { arguments: { body: `${index} ${'c'.repeat(1000)}`, issueId: issue.id }, name: 'add_comment' },
        Schema.Unknown,
      )
    })
    const res = await tool(
      fixture,
      {
        arguments: {
          issueId: issue.id,
        },
        name: 'list_comments',
      },
      TruncatedPage,
    )
    expect(res.items).toHaveLength(30)
    expect(res.truncated).toBeUndefined()
  })
})
describe('covers PROJ-920: MCP tool arguments are type-checked before the handler runs', () => {
  beforeAll(raiseCatalogRateLimit)

  test('treats optional query nullish values at the MCP tool boundary', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)

    const issueList = await rpc(testFixture.workspace.id, headers, {
      name: 'list_issues',
      // oxlint-disable-next-line unicorn/no-null -- MCP accepts an explicit null body length for the optional query argument.
      arguments: { bodyChars: null },
    })
    expect(toolError(issueList)).toBeUndefined()

    const wikiSearch = await rpc(testFixture.workspace.id, headers, {
      name: 'search_wiki',
      // oxlint-disable-next-line unicorn/no-null -- The initial wiki search accepts an explicitly null cursor.
      arguments: { cursor: null, query: 'no matching test page' },
    })
    expect(toolError(wikiSearch)).toBeUndefined()

    const wikiChanges = await rpc(testFixture.workspace.id, headers, {
      name: 'list_wiki_changes',
      // oxlint-disable-next-line unicorn/no-null -- Wiki changes accepts a supplied null start time.
      arguments: { since: null },
    })
    expect(toolError(wikiChanges)?.code).toBe('validation')
  })

  test('still reports missing required arguments by name (PROJ-877)', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const res = await rpc(testFixture.workspace.id, headers, {
      name: 'create_issue',
      arguments: {},
    })
    const err = toolError(res)
    expect(err?.code).toBe('validation')
    expect(err?.message).toContain('Missing required argument(s)')
    expect(err?.fields).toBeDefined()
    expect(err?.fields).toHaveProperty('title')
  })
})
