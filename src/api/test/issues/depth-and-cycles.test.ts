import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedFixture, seedIssue, seedProject } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'

import { seedScenarioFixture } from './scenario-fixture.ts'

describe('issues API', () => {
  test('handles PATCH rejects a parentId that would create a cycle', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedScenarioFixture()
    // A → B → C; try to set A.parentId = C (cycle: A is ancestor of C)
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'A' })
    const currentIssue = await seedIssue(workspaceId, projectId, userId, { parentId: issue.id, title: 'B' })
    const childIssue = await seedIssue(workspaceId, projectId, userId, { parentId: currentIssue.id, title: 'C' })

    const res = await fetchNativeApi(`http://localhost/api/issues/${issue.id}`, {
      body: JSON.stringify({ parentId: childIssue.id }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })
    expect(res.status).toBe(400)
  })

  test('handles POST rejects parent that would exceed depth cap of 5', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedScenarioFixture()
    // Build a chain root → L1 → L2 → L3 → L4 → L5 (L5 is at depth 5)
    const root = await seedIssue(workspaceId, projectId, userId, { title: 'Root' })
    const l1 = await seedIssue(workspaceId, projectId, userId, { parentId: root.id, title: 'L1' })
    const l2 = await seedIssue(workspaceId, projectId, userId, { parentId: l1.id, title: 'L2' })
    const l3 = await seedIssue(workspaceId, projectId, userId, { parentId: l2.id, title: 'L3' })
    const l4 = await seedIssue(workspaceId, projectId, userId, { parentId: l3.id, title: 'L4' })
    const l5 = await seedIssue(workspaceId, projectId, userId, { parentId: l4.id, title: 'L5' })

    // L5 is at depth 5; adding a child would be depth 6 — must be rejected
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ parentId: l5.id, projectId, title: 'L6 (should fail)' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(400)
  })

  test('handles POST accepts parent at depth 4 (child at depth 5 is allowed)', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedScenarioFixture()
    const root = await seedIssue(workspaceId, projectId, userId, { title: 'Root' })
    const l1 = await seedIssue(workspaceId, projectId, userId, { parentId: root.id, title: 'L1' })
    const l2 = await seedIssue(workspaceId, projectId, userId, { parentId: l1.id, title: 'L2' })
    const l3 = await seedIssue(workspaceId, projectId, userId, { parentId: l2.id, title: 'L3' })
    const l4 = await seedIssue(workspaceId, projectId, userId, { parentId: l3.id, title: 'L4' })

    // L4 is at depth 4; adding a child would be depth 5 — must be allowed
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ parentId: l4.id, projectId, title: 'L5 (should succeed)' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(201)
  })

  test('handles GET /api/issues?parentId= filters to direct children', async () => {
    const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
    const parent = await seedIssue(workspaceId, projectId, userId, { title: 'Parent' })
    await seedIssue(workspaceId, projectId, userId, { parentId: parent.id, title: 'Child 1' })
    await seedIssue(workspaceId, projectId, userId, { parentId: parent.id, title: 'Child 2' })
    await seedIssue(workspaceId, projectId, userId, { title: 'Top-level issue' })

    const { page } = await listIssues(`http://localhost/api/issues?parentId=${parent.id}`)
    expect(page.items).toHaveLength(2)
    const titles = (page.items as { title: string }[]).map((issue) => issue.title)
    expect(titles).toContain('Child 1')
    expect(titles).toContain('Child 2')
  })

  test('handles POST rejects parentId from a different workspace', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const other = await seedFixture()
    const otherProject = await seedProject(other.workspace.id, 'OTH')
    const otherIssue = await seedIssue(other.workspace.id, otherProject.id, other.user.id, {
      title: 'Other ws issue',
    })

    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ parentId: otherIssue.id, projectId, title: 'Cross-ws child' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(404)
  })

  test("covers PROJ-389: another workspace's owner cannot create an issue in this project", async () => {
    const { projectId } = await seedScenarioFixture()
    const other = await seedFixture({ role: 'owner' })
    const res = await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        authHeaders(other.token, other.workspace.slug),
        JSON.stringify({ projectId, title: 'Cross-workspace write' }),
      ),
    )
    expect(res.status).toBe(404)
  })
})
