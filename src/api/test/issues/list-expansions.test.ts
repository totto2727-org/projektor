import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedMember, seedUser } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'

import { seedIssueRollupFixture } from './scenario-fixture.ts'

describe('issues API — includeRollups/includeBody/assignee=me (perf sweep)', () => {
  // PROJ-442
  test('list items omit body by default; includeBody=1 restores it', async () => {
    const { listIssues, projectId, slug, token } = await seedIssueRollupFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ body: 'Some body text', projectId, title: 'Has a body' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page: defaultPage } = await listIssues('http://localhost/api/issues')
    expect(defaultPage.items).toHaveLength(1)
    expect('body' in defaultPage.items[0]).toBe(false)

    const { page: withBody } = await listIssues('http://localhost/api/issues?includeBody=1')
    expect(withBody.items[0].body).toBe('Some body text')
  })

  // PROJ-444
  test("assignee=me returns the calling user's issues", async () => {
    const { listIssues, projectId, slug, token, userId } = await seedIssueRollupFixture()
    const other = await seedUser('me-filter-other@example.com')
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ assigneeId: userId, projectId, title: 'Assigned to me' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Assigned to someone else', assigneeId: other.id }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page } = await listIssues('http://localhost/api/issues?assignee=me')
    expect(page.items).toHaveLength(1)
    expect(page.items[0].title).toBe('Assigned to me')
  })

  test('assignee filter still accepts a literal user id', async () => {
    const { listIssues, projectId, slug, token, workspaceId } = await seedIssueRollupFixture()
    const other = await seedUser('literal-id-filter@example.com')
    await seedMember(workspaceId, other.id)
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Assigned to other', assigneeId: other.id }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page } = await listIssues(`http://localhost/api/issues?assignee=${other.id}`)
    expect(page.items).toHaveLength(1)
    expect(page.items[0].title).toBe('Assigned to other')
  })
})
