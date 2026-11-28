import { describe, expect, test } from 'vite-plus/test'

import { seedIssue } from '#api/test/helpers.ts'
import { runIndexedInOrder } from '#tests/run-effect.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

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
    expect(first.nextCursor).not.toBeNull()

    const { page: second } = await listIssues(`http://localhost/api/issues?limit=2&cursor=${first.nextCursor}`)
    expect(second.items).toHaveLength(1)
    expect(second.nextCursor).toBeNull()
  })

  // PROJ-248: seeds 35 issues sequentially; full-suite contention pushes this past the 5s default
  test('defaults to 30 rows per page when no limit is given (PROJ-201)', async () => {
    const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
    const base = 1_700_000_000
    await runIndexedInOrder(35, async (index): Promise<void> => {
      await seedIssue(workspaceId, projectId, userId, {
        createdAt: base + index,
        title: `Issue ${index}`,
      })
    })

    // No explicit limit → the service default (30) applies, with a cursor for the rest.
    const { page: first } = await listIssues('http://localhost/api/issues')
    expect(first.items).toHaveLength(30)
    expect(first.nextCursor).not.toBeNull()

    const { page: second } = await listIssues(`http://localhost/api/issues?cursor=${first.nextCursor}`)
    expect(second.items).toHaveLength(5)
    expect(second.nextCursor).toBeNull()
  }, 15_000)

  test('reports the real total match count, not just the loaded page size (PROJ-303)', async () => {
    const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
    const base = 1_700_000_000
    await runIndexedInOrder(35, async (index): Promise<void> => {
      await seedIssue(workspaceId, projectId, userId, {
        createdAt: base + index,
        title: `Issue ${index}`,
      })
    })

    /*
     * The first page only loads 30 rows, but `total` must reflect all 35 matches —
     * this is what the frontend header count relies on instead of items.length.
     */
    const { page: first } = await listIssues('http://localhost/api/issues')
    expect(first.items).toHaveLength(30)
    expect(first.total).toBe(35)

    // PROJ-857: later pages skip the COUNT(*) — the client keeps the first page's total.
    const { page: second } = await listIssues(`http://localhost/api/issues?cursor=${first.nextCursor}`)
    expect(second.total).toBeNull()
    expect(second.items).toHaveLength(5)
  })
})
