import { Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { authHeaders, seedIssue, seedProject } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'

import { seedIssueRollupFixture } from './scenario-fixture.ts'

describe('issues API — includeRollups/includeBody/assignee=me (perf sweep)', () => {
  // PROJ-441
  test('includeRollups=1 attaches a rollup per item for parents with mixed-status children', async () => {
    const { listIssues, projectId, slug, token, userId, workspaceId } = await seedIssueRollupFixture()
    const parentRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Parent with children' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: parentId } = await readNativeJson(parentRes, IdResponse)
    await seedIssue(workspaceId, projectId, userId, { parentId, status: 'backlog' })
    await seedIssue(workspaceId, projectId, userId, { parentId, status: 'backlog' })
    await seedIssue(workspaceId, projectId, userId, { parentId, status: 'done' })

    const { page } = await listIssues(`http://localhost/api/issues?noParent=true&includeRollups=1`)
    const parentItem = page.items.find((item) => item.id === parentId)
    expect(parentItem).toMatchObject({ rollup: { total: 3, byStatus: { backlog: 2, done: 1 }, done: 1, remaining: 2 } })
  })

  test('without includeRollups, items carry no rollup key', async () => {
    const { listIssues, projectId, slug, token } = await seedIssueRollupFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'No rollup wanted' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { page } = await listIssues('http://localhost/api/issues')
    expect(page.items).toHaveLength(1)
    expect('rollup' in page.items[0]).toBe(false)
  })

  test("includeRollups counts children in a different project the same as getIssue's own rollup", async () => {
    const { listIssues, projectId, slug, token, userId, workspaceId } = await seedIssueRollupFixture()
    const otherProject = await seedProject(workspaceId, 'OTH')
    const parentRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Cross-project parent' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: parentId } = await readNativeJson(parentRes, IdResponse)
    await seedIssue(workspaceId, otherProject.id, userId, { parentId, status: 'done' })

    // The rollup from getIssue (unaffected by this change) — the baseline to match.
    const getRes = await fetchNativeApi(`http://localhost/api/issues/${parentId}`, {
      headers: authHeaders(token, slug),
    })
    const single = await readNativeJson(
      getRes,
      Schema.Struct({ rollup: Schema.Struct({ done: Schema.Number, total: Schema.Number }) }),
    )
    expect(single.rollup.total).toBe(1)
    expect(single.rollup.done).toBe(1)

    const { page } = await listIssues(`http://localhost/api/issues?noParent=true&includeRollups=1`)
    const parentItem = page.items.find((item) => item.id === parentId)
    expect(parentItem).toHaveProperty('rollup.total', single.rollup.total)
    expect(parentItem).toHaveProperty('rollup.done', single.rollup.done)
  })

  test('includeRollups groups by raw status even when status_category diverges, matching getIssue', async () => {
    const { listIssues, projectId, slug, token, userId, workspaceId } = await seedIssueRollupFixture()
    const parentRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Category-divergent parent' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: parentId } = await readNativeJson(parentRes, IdResponse)
    const { id: childId } = await seedIssue(workspaceId, projectId, userId, {
      parentId,
      status: 'backlog',
    })
    /*
     * Custom-status issues carry a status_category distinct from their raw status;
     * the list rollup must still key byStatus on the raw status like getIssue does.
     */
    await env.DB.prepare("UPDATE issues SET status_category = 'done' WHERE id = ?").bind(childId).run()

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${parentId}`, {
      headers: authHeaders(token, slug),
    })
    const singleShape = Schema.Struct({
      rollup: Schema.Struct({
        byStatus: Schema.Record(Schema.String, Schema.Number),
        done: Schema.Number,
        total: Schema.Number,
      }),
    })
    const single = await readNativeJson(getRes, singleShape)

    const { page } = await listIssues(`http://localhost/api/issues?noParent=true&includeRollups=1`)
    const parentItem = page.items.find((item) => item.id === parentId)
    assert.exists(parentItem)
    expect(parentItem.rollup).toStrictEqual(single.rollup)
    expect(single.rollup.byStatus).toStrictEqual({ backlog: 1 })
    expect(parentItem).toHaveProperty('rollup.done', 0)
  })
})
