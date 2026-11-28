import { describe, expect, test } from 'vite-plus/test'

import { seedIssue, seedProject } from '#api/test/helpers.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { runIndexedInOrder } from '#tests/run-effect.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

describe('issues API', () => {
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
