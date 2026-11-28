import { Predicate } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { seedIssue } from '#api/test/helpers.ts'
import { currentEpochSeconds } from '#contracts/time.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

const completedAtOf = async function completedAtOf(id: string): Promise<number | null> {
  const row = await env.DB.prepare('SELECT completed_at FROM issues WHERE id = ?')
    .bind(id)
    .first<{ completed_at: number | null }>()
  assert.exists(row)
  return row.completed_at
}

describe('issues API', () => {
  test('stamps completed_at when an issue enters a done status and clears it on exit (PROJ-212)', async () => {
    const { patch, projectId, userId, workspaceId } = await seedScenarioFixture()
    // 3 API requests (DB seed + 3 patch), under the rate-limit window.
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Will complete' })
    const { id } = issue
    await expect(completedAtOf(id)).resolves.toBeNull()

    await patch(id, {
      status: 'done',
      completionReport: { summary: 'Done', verification: 'pnpm test' },
    })
    const completed = await completedAtOf(id)
    expect(completed).toSatisfy(Predicate.isNumber)

    // Re-saving while still done keeps the original completion time.
    await patch(id, { priority: 'high' })
    await expect(completedAtOf(id)).resolves.toBe(completed)

    // Leaving done clears it.
    await patch(id, { status: 'in_progress' })
    await expect(completedAtOf(id)).resolves.toBeNull()
  })

  test('filters by completedAfter / completedBefore (PROJ-212)', async () => {
    const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
    // Seed + stamp completion via env.DB so only the 2 list calls hit the API.
    const older = await seedIssue(workspaceId, projectId, userId, { title: 'Completed long ago' })
    const recent = await seedIssue(workspaceId, projectId, userId, { title: 'Completed just now' })
    const now = currentEpochSeconds()
    await env.DB.prepare('UPDATE issues SET completed_at = ? WHERE id = ?')
      .bind(now - 10 * 86_400, older.id)
      .run()
    await env.DB.prepare('UPDATE issues SET completed_at = ? WHERE id = ?').bind(now, recent.id).run()

    // 1 day ago
    const cutoff = now - 86_400

    const before = await listIssues(`http://localhost/api/issues?completedBefore=${cutoff}`)
    expect((before.page.items as { title: string }[]).map((issue) => issue.title)).toStrictEqual(['Completed long ago'])

    const after = await listIssues(`http://localhost/api/issues?completedAfter=${cutoff}`)
    expect((after.page.items as { title: string }[]).map((issue) => issue.title)).toStrictEqual(['Completed just now'])
  })

  test('filters by updatedAfter / updatedBefore (PROJ-212)', async () => {
    const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
    const now = currentEpochSeconds()
    const stale = await seedIssue(workspaceId, projectId, userId, { title: 'Edited long ago' })
    const fresh = await seedIssue(workspaceId, projectId, userId, { title: 'Edited just now' })
    await env.DB.prepare('UPDATE issues SET updated_at = ? WHERE id = ?')
      .bind(now - 10 * 86_400, stale.id)
      .run()
    await env.DB.prepare('UPDATE issues SET updated_at = ? WHERE id = ?').bind(now, fresh.id).run()

    const cutoff = now - 86_400

    const before = await listIssues(`http://localhost/api/issues?updatedBefore=${cutoff}`)
    expect((before.page.items as { title: string }[]).map((issue) => issue.title)).toStrictEqual(['Edited long ago'])

    const after = await listIssues(`http://localhost/api/issues?updatedAfter=${cutoff}`)
    expect((after.page.items as { title: string }[]).map((issue) => issue.title)).toStrictEqual(['Edited just now'])
  })
})
