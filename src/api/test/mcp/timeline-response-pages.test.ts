import { Schema } from 'effect'
import { beforeAll, beforeEach, describe, expect, test } from 'vite-plus/test'

import { seedIssue } from '#api/test/helpers.ts'
import { ItemsResponse, MessageBodiesResponse } from '#api/test/response-json.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { raiseResponseRateLimit, seedResponseContext, CursorPage, tool } from './response-shaping-scenario-fixture.ts'
import type { ResponseShapingTestContext } from './response-shaping-scenario-fixture.ts'

const RequiredCursorPage = Schema.Struct({ ...ItemsResponse.fields, next: Schema.String })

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
})
