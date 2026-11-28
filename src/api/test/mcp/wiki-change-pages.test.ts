import { Schema } from 'effect'
import { beforeAll, beforeEach, describe, expect, test } from 'vite-plus/test'

import { ItemsResponse, SlugResponse } from '#api/test/response-json.ts'
import { currentEpochSeconds } from '#contracts/time.ts'

import { raiseResponseRateLimit, seedResponseContext, CursorPage, tool } from './response-shaping-scenario-fixture.ts'
import type { ResponseShapingTestContext } from './response-shaping-scenario-fixture.ts'

const WikiSectionResult = Schema.Struct({ contentTruncated: Schema.optional(Schema.Boolean) })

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
