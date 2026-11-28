import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedIssue, seedTaskType } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

describe('issues API', () => {
  test('noParent=true returns only issues without a parent', async () => {
    const { listIssues, projectId, slug, token } = await seedScenarioFixture()
    const r1 = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Parent issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: parentId } = await readNativeJson(r1, IdResponse)

    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ parentId, projectId, title: 'Child issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { page } = await listIssues('http://localhost/api/issues?noParent=true')
    expect(page.items).toHaveLength(1)
    expect((page.items[0] as { title: string }).title).toBe('Parent issue')
  })

  test('excludeTypeIds drops issues of those types but keeps untyped ones (PROJ-202)', async () => {
    const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
    const epic = await seedTaskType(workspaceId, { key: 'epic', name: 'Epic' })
    await seedIssue(workspaceId, projectId, userId, { title: 'An epic', typeId: epic.id })
    await seedIssue(workspaceId, projectId, userId, { title: 'A plain issue' })

    const { page } = await listIssues(`http://localhost/api/issues?excludeTypeIds=${epic.id}`)
    const titles = (page.items as { title: string }[]).map((issue) => issue.title).toSorted()
    // The epic is excluded; the untyped (NULL type_id) issue must NOT be dropped.
    expect(titles).toStrictEqual(['A plain issue'])
  })
})
