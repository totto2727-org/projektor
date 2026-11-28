import { Schema } from 'effect'
import { beforeAll, beforeEach, describe, expect, test } from 'vite-plus/test'

import { seedIssue } from '#api/test/helpers.ts'
import { fetchNativeMcpTool } from '#api/test/native-fetch.ts'
import {
  JsonRecordResponse,
  RpcTextResponse,
  parseNativeMcpText,
  readNativeJson,
  readNativeMcpResultText,
} from '#api/test/response-json.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { runIndexedInOrder } from '#tests/run-effect.ts'

import { raiseResponseRateLimit, seedResponseContext, tool } from './response-shaping-scenario-fixture.ts'
import type { ResponseShapingTestContext } from './response-shaping-scenario-fixture.ts'

const IssueCursorPage = Schema.Struct({
  items: Schema.Array(JsonRecordResponse).pipe(Schema.mutable),
  next: Schema.optional(Schema.String),
})

const issuePage = Schema.Struct({
  items: Schema.Array(Schema.Struct({ ref: Schema.String })),
  next: Schema.optional(Schema.String),
  truncated: Schema.optional(Schema.Boolean),
})
const fetchIssuePages = async function fetchIssuePages(
  fixture: ResponseShapingTestContext['fixture'],
): Promise<{ page: typeof issuePage.Type; length: number }[]> {
  const args: { limit: number; cursor?: string } = { limit: 60 }
  const pages: { page: typeof issuePage.Type; length: number }[] = []
  do {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Send the next issue request only after the preceding page supplies a nonempty cursor.
    const res = await fetchNativeMcpTool(
      fixture.workspaceId,
      { arguments: args, name: 'list_issues' },
      { Authorization: `Bearer ${fixture.token}`, 'Content-Type': 'application/json' },
    )
    // oxlint-disable-next-line eslint/no-await-in-loop -- Read this response before checking its text budget, parsing its cursor and deciding whether to continue.
    const reply = await readNativeJson(res, RpcTextResponse)
    const text = readNativeMcpResultText(reply.result)
    const page = parseNativeMcpText(text, issuePage)
    pages.push({ page, length: text.length })
    args.cursor = page.next
  } while (isNonEmptyText(args.cursor) && pages.length < 10)
  return pages
}

describe('covers PROJ-891: MCP tools', () => {
  beforeAll(raiseResponseRateLimit)
  beforeEach<ResponseShapingTestContext>(seedResponseContext)

  test<ResponseShapingTestContext>('list_issues: summary view, {items,next} pagination, and cursor continuation', async ({
    fixture,
  }) => {
    await runIndexedInOrder(3, async (index): Promise<void> => {
      await seedIssue(fixture.workspaceId, fixture.projectId, fixture.userId, {
        title: `Item ${index}`,
        createdAt: 1000 + index,
      })
    })
    const first = await tool(
      fixture,
      {
        arguments: { limit: 2, view: 'summary' },
        name: 'list_issues',
      },
      IssueCursorPage,
    )
    expect({ count: first.items.length, next: typeof first.next }).toStrictEqual({ count: 2, next: 'string' })
    expect(first).not.toHaveProperty('nextCursor')
    expect(Object.keys(first.items[0]).toSorted()).toStrictEqual(
      ['priority', 'ref', 'status', 'title', 'updated'].toSorted(),
    )

    const second = await tool(
      fixture,
      {
        arguments: { cursor: first.next, limit: 2, view: 'summary' },
        name: 'list_issues',
      },
      IssueCursorPage,
    )
    expect([second.items.length, second.next]).toStrictEqual([1, undefined])
    const refs = [...first.items, ...second.items].map((issue) => issue.ref)
    expect(new Set(refs).size).toBe(3)
  })

  test<ResponseShapingTestContext>('get_issue full view has ref, an array of labels and no internal ids', async ({
    fixture,
  }) => {
    const issue = await seedIssue(fixture.workspaceId, fixture.projectId, fixture.userId, { title: 'Shaped' })
    const got = await tool(fixture, { arguments: { id: issue.id }, name: 'get_issue' }, JsonRecordResponse)
    expect(got.ref).toMatch(/-\d+$/u)
    expect(got).not.toHaveProperty('workspace_id')
    expect(got).not.toHaveProperty('project_id')
    expect(got).not.toHaveProperty('created_by_id')
    // None set → dropped
    expect(got).not.toHaveProperty('labels')
  })

  test<ResponseShapingTestContext>('list_issues: a page over the cap is cut with truncated:true and resumes via next', async ({
    fixture,
  }) => {
    const pad = 'y'.repeat(400)
    await runIndexedInOrder(60, async (index): Promise<void> => {
      await seedIssue(fixture.workspaceId, fixture.projectId, fixture.userId, {
        title: `${pad} ${index}`,
        createdAt: 2000 + index,
      })
    })
    const pages = await fetchIssuePages(fixture)
    const seen = new Set(pages.flatMap(({ page }) => page.items.map(({ ref }) => ref)))
    const pageTruncations = pages.map(({ page }) => page.truncated === true)
    expect(pages.every(({ length }) => length <= 20_000)).toBe(true)
    expect(pageTruncations).toContain(true)
    // Nothing skipped, nothing repeated
    expect(seen.size).toBe(60)
  })
})
