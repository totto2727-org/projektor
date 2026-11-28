import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedIssue, seedProject, seedTaskStatus } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

describe('issues API', () => {
  test('filters by multiple statusIds (OR)', async () => {
    const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
    const s1 = await seedTaskStatus(workspaceId, { category: 'todo', key: 'todo', name: 'Todo' })
    const s2 = await seedTaskStatus(workspaceId, { category: 'done', key: 'done', name: 'Done' })
    const s3 = await seedTaskStatus(workspaceId, {
      category: 'in_progress',
      key: 'in_progress',
      name: 'In Progress',
    })

    await seedIssue(workspaceId, projectId, userId, {
      statusId: s1.id,
      title: 'Todo item',
    })
    await seedIssue(workspaceId, projectId, userId, {
      statusId: s2.id,
      title: 'Done item',
    })
    await seedIssue(workspaceId, projectId, userId, {
      statusId: s3.id,
      title: 'In progress item',
    })

    const { page } = await listIssues(`http://localhost/api/issues?statusIds=${s1.id},${s2.id}`)
    expect(page.items).toHaveLength(2)
    const titles = (page.items as { title: string }[]).map((issue) => issue.title).toSorted()
    expect(titles).toStrictEqual(['Done item', 'Todo item'])
  })

  test('filters by multiple priorities (OR)', async () => {
    const { listIssues, projectId, slug, token } = await seedScenarioFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ priority: 'urgent', projectId, title: 'Urgent issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ priority: 'high', projectId, title: 'High issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ priority: 'low', projectId, title: 'Low issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page } = await listIssues('http://localhost/api/issues?priorities=urgent,high')
    expect(page.items).toHaveLength(2)
    const titles = (page.items as { title: string }[]).map((issue) => issue.title).toSorted()
    expect(titles).toStrictEqual(['High issue', 'Urgent issue'])
  })

  test('filters by projectId', async () => {
    const { listIssues, projectId, slug, token, workspaceId } = await seedScenarioFixture()
    const project2 = await seedProject(workspaceId)

    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Project 1 issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId: project2.id, title: 'Project 2 issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page } = await listIssues(`http://localhost/api/issues?project=${project2.id}`)
    expect(page.items).toHaveLength(1)
    expect((page.items[0] as { title: string }).title).toBe('Project 2 issue')
  })
})
