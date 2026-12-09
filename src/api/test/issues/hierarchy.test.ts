import { describe, expect, test, assert } from '@effect/vitest'
import { Schema } from 'effect'

import { env } from '#api/test/fixture-api.ts'
import { authHeaders, seedIssue, seedProject, seedProjectFixture } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { seedScenarioFixture, seedIssueRollupFixture } from './scenario-fixture.ts'

describe('issues API', () => {
  // ---- Hierarchy (parent_id) tests ----

  test('handles POST creates a child issue with parentId', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const parentRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Parent issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: parentId } = await readNativeJson(parentRes, IdResponse)

    const childRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ parentId, projectId, title: 'Child issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(childRes.status).toBe(201)

    const { id: childId } = await readNativeJson(childRes, IdResponse)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${childId}`, {
      headers: authHeaders(token, slug),
    })
    const child = await readNativeJson(getRes, Schema.Struct({ parent_id: Schema.String }))

    expect(child.parent_id).toBe(parentId)
  })

  test('handles GET issue includes rollup of child status counts', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedScenarioFixture()
    const parentRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Parent for rollup' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: parentId } = await readNativeJson(parentRes, IdResponse)

    // Create 3 children: 2 backlog, 1 done
    await seedIssue(workspaceId, projectId, userId, { parentId, status: 'backlog' })
    await seedIssue(workspaceId, projectId, userId, { parentId, status: 'backlog' })
    await seedIssue(workspaceId, projectId, userId, { parentId, status: 'done' })

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${parentId}`, {
      headers: authHeaders(token, slug),
    })
    const issueShape = Schema.Struct({
      rollup: Schema.Struct({ byStatus: Schema.Record(Schema.String, Schema.Number), total: Schema.Number }),
    })
    const issue = await readNativeJson(getRes, issueShape)

    expect(issue.rollup.total).toBe(3)
    expect(issue.rollup.byStatus.backlog).toBe(2)
    expect(issue.rollup.byStatus.done).toBe(1)
  })

  test('handles GET issue with no children returns empty rollup', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Childless issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id } = await readNativeJson(createRes, IdResponse)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issueShape = Schema.Struct({
      rollup: Schema.Struct({ byStatus: Schema.Record(Schema.String, Schema.Number), total: Schema.Number }),
    })
    const issue = await readNativeJson(getRes, issueShape)

    expect(issue.rollup.total).toBe(0)
    expect(Object.keys(issue.rollup.byStatus)).toStrictEqual([])
  })
})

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
})

describe('issues API — includeRollups/includeBody/assignee=me (perf sweep) (continued)', () => {
  // PROJ-441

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

describe('issues KV cache', () => {
  test('getIssue: row is always fresh; rollup/custom fields come from the KV cache (PROJ-863)', async () => {
    const { projectId, slug, token } = await seedProjectFixture()
    const createRes = await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        {
          Authorization: `Bearer ${token}`,
          'X-Workspace-Slug': slug,
          'Content-Type': 'application/json',
        },
        JSON.stringify({ projectId, title: 'Cache me' }),
      ),
    )
    const { id } = await readNativeJson(createRes, IdResponse)

    // First GET populates KV cache
    const first = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Workspace-Slug': slug,
        'Content-Type': 'application/json',
      },
    })
    const firstIssue = await readNativeJson(first, Schema.Struct({ title: Schema.String }))

    expect(firstIssue.title).toBe('Cache me')

    // Change the row AND add a child behind the service's back: the row is re-read
    // (fresh title), the rollup comes from the cache (child not counted yet).
    await env.DB.prepare("UPDATE issues SET title = 'D1 was read' WHERE id = ?").bind(id).run()
    await env.DB.prepare(
      `INSERT INTO issues (id, workspace_id, project_id, number, title, status, priority, labels,
			   parent_id, created_by_id, created_at, updated_at)
			 SELECT ?, workspace_id, project_id, number + 1000, 'sneaky child', 'todo', 'none', '[]',
			   id, created_by_id, created_at, updated_at FROM issues WHERE id = ?`,
    )
      .bind(await runTestEffect(fixtureUuid), id)
      .run()

    // Second GET should return the cached value, not the corrupted D1 row
    const second = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Workspace-Slug': slug,
        'Content-Type': 'application/json',
      },
    })
    const secondIssue = await readNativeJson(
      second,
      Schema.Struct({ rollup: Schema.Struct({ total: Schema.Number }), title: Schema.String }),
    )

    expect(secondIssue.title).toBe('D1 was read')
    expect(secondIssue.rollup.total).toBe(0)
  })
})
