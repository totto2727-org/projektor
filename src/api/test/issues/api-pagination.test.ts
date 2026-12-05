import { Schema } from 'effect'
import { describe, expect, test, beforeAll, beforeEach } from 'vite-plus/test'

import { seedIssue, seedProject } from '#api/test/helpers.ts'
import { raiseResponseRateLimit, seedResponseContext, tool } from '#api/test/mcp/response-shaping-scenario-fixture.ts'
import type { ResponseShapingTestContext } from '#api/test/mcp/response-shaping-scenario-fixture.ts'
import { fetchNativeMcpTool } from '#api/test/native-fetch.ts'
import {
  JsonRecordResponse,
  RpcTextResponse,
  parseNativeMcpText,
  readNativeJson,
  readNativeMcpResultText,
} from '#api/test/response-json.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { runIndexedInOrder } from '#tests/run-effect.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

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
const seedTwoPageIssueList = async function seedTwoPageIssueList(): Promise<
  Awaited<ReturnType<typeof seedScenarioFixture>>['listIssues']
> {
  const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
  const base = 1_700_000_000
  await runIndexedInOrder(35, async (index): Promise<void> => {
    await seedIssue(workspaceId, projectId, userId, {
      createdAt: base + index,
      title: `Issue ${index}`,
    })
  })
  return listIssues
}

describe('issues API', () => {
  test('cursor pagination returns next page', async () => {
    const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
    // Seed with explicit distinct timestamps so cursor (created_at <) math works correctly
    const base = 1_700_000_000
    await seedIssue(workspaceId, projectId, userId, { createdAt: base + 100, title: 'Issue 1' })
    await seedIssue(workspaceId, projectId, userId, { createdAt: base + 200, title: 'Issue 2' })
    await seedIssue(workspaceId, projectId, userId, { createdAt: base + 300, title: 'Issue 3' })

    const { page: first } = await listIssues('http://localhost/api/issues?limit=2')
    expect(first.items).toHaveLength(2)
    expect(first.nextCursor).toSatisfy(isNonEmptyText)

    const { page: second } = await listIssues(`http://localhost/api/issues?limit=2&cursor=${first.nextCursor}`)
    expect(second.items).toHaveLength(1)
    expect(second).not.toHaveProperty('nextCursor')
  })

  // PROJ-248: seeds 35 issues sequentially; full-suite contention pushes this past the 5s default
  test('defaults to 30 rows per page when no limit is given (PROJ-201)', async () => {
    const listIssues = await seedTwoPageIssueList()

    // No explicit limit → the service default (30) applies, with a cursor for the rest.
    const { page: first } = await listIssues('http://localhost/api/issues')
    expect(first.items).toHaveLength(30)
    expect(first.nextCursor).toSatisfy(isNonEmptyText)

    const { page: second } = await listIssues(`http://localhost/api/issues?cursor=${first.nextCursor}`)
    expect(second.items).toHaveLength(5)
    expect(second).not.toHaveProperty('nextCursor')
  }, 15_000)

  test('reports the real total match count, not just the loaded page size (PROJ-303)', async () => {
    const listIssues = await seedTwoPageIssueList()

    /*
     * The first page only loads 30 rows, but `total` must reflect all 35 matches —
     * this is what the frontend header count relies on instead of items.length.
     */
    const { page: first } = await listIssues('http://localhost/api/issues')
    expect(first.items).toHaveLength(30)
    expect(first.total).toBe(35)

    // PROJ-857: later pages skip the COUNT(*) — the client keeps the first page's total.
    const { page: second } = await listIssues(`http://localhost/api/issues?cursor=${first.nextCursor}`)
    expect(second).not.toHaveProperty('total')
    expect(second.items).toHaveLength(5)
  })

  test('projectId filter scopes results to that project only', async () => {
    const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
    const otherProject = await seedProject(workspaceId, 'OTH')
    await seedIssue(workspaceId, projectId, userId, { title: 'Project A issue' })
    await seedIssue(workspaceId, otherProject.id, userId, { title: 'Project B issue' })

    const { page } = await listIssues(`http://localhost/api/issues?project=${projectId}`)
    expect(page.items).toHaveLength(1)
    expect((page.items[0] as { title: string }).title).toBe('Project A issue')
  })

  // PROJ-248: seeds 65 issues sequentially; full-suite contention pushes this past the 5s default
  test('projectId filter returns all project issues up to limit, not just newest workspace-wide', async () => {
    const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
    // Seed a second project with many newer issues so workspace-wide listing would return them first
    const newerProject = await seedProject(workspaceId, 'NEW')
    const base = currentEpochSeconds()
    await runIndexedInOrder(55, async (index): Promise<void> => {
      await seedIssue(workspaceId, newerProject.id, userId, {
        createdAt: base + index + 1,
        title: `Newer issue ${index}`,
      })
    })
    // Seed issues in projectId with older timestamps — would be cut off by workspace-wide limit=50
    await runIndexedInOrder(10, async (index): Promise<void> => {
      await seedIssue(workspaceId, projectId, userId, {
        createdAt: base - 1000 + index,
        title: `Older issue ${index}`,
      })
    })

    // Without projectId: only newest 50 come back — all from newerProject
    const { page: all } = await listIssues('http://localhost/api/issues?limit=50')
    const allTitles = all.items.map((item) => (item as { title: string }).title)
    expect(allTitles.some((title) => title.startsWith('Older issue'))).toBe(false)

    // With projectId: all 10 project-scoped issues come back regardless of workspace age
    const { page: scoped } = await listIssues(`http://localhost/api/issues?project=${projectId}&limit=100`)
    expect(scoped.items).toHaveLength(10)
    expect(scoped.items.every((item) => (item as { title: string }).title.startsWith('Older issue'))).toBe(true)
  }, 15_000)
})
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
