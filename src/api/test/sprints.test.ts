import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from '@effect/vitest'
import { Schema } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runIndexedInOrder, runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture, seedIssue, seedProject, seedProjectFixture } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { IdResponse, ItemsResponse, readNativeJson } from './response-json.ts'

interface SprintTestContext {
  projectFixture: Awaited<ReturnType<typeof seedProjectFixture>>
}
type SprintRequestFixture = Pick<Awaited<ReturnType<typeof seedProjectFixture>>, 'slug' | 'token'>

const IssueSprintResponse = Schema.Struct({ id: Schema.String, sprint_id: Schema.optionalKey(Schema.String) })

const createSprint = async function createSprint(
  { slug, token }: SprintRequestFixture,
  body: Record<string, unknown>,
): Promise<Response> {
  return fetchNativeApi('http://localhost/api/sprints', {
    body: JSON.stringify(body),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
}

const seedSprintContext = async function seedSprintContext(context: SprintTestContext): Promise<void> {
  context.projectFixture = await seedProjectFixture()
}

describe('sprint creation and reads', () => {
  beforeEach<SprintTestContext>(seedSprintContext)

  test<SprintTestContext>('handles POST /api/sprints creates a sprint', async ({
    projectFixture: { projectId, slug, token },
  }) => {
    const res = await createSprint({ slug, token }, { projectId, name: 'Sprint 1' })

    expect(res.status).toBe(201)

    const body = await readNativeJson(res, IdResponse)

    expect(isNonEmptyText(body.id)).toBe(true)
  })

  test<SprintTestContext>('handles GET /api/sprints?projectId= returns empty list initially', async ({
    projectFixture: { projectId, slug, token },
  }) => {
    const res = await fetchNativeApi(`http://localhost/api/sprints?projectId=${projectId}`, {
      headers: authHeaders(token, slug),
    })

    expect(res.status).toBe(200)

    const body = await readNativeJson(res, ItemsResponse)

    expect(Array.isArray(body.items)).toBe(true)
    expect(body.items).toHaveLength(0)
  })

  test<SprintTestContext>('handles POST then GET lists the sprint', async ({
    projectFixture: { projectId, slug, token },
  }) => {
    await createSprint({ slug, token }, { projectId, name: 'Sprint 1', goal: 'Ship the feature' })

    const res = await fetchNativeApi(`http://localhost/api/sprints?projectId=${projectId}`, {
      headers: authHeaders(token, slug),
    })
    const bodyShape = Schema.Struct({
      items: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)).pipe(Schema.mutable),
    })
    const body = await readNativeJson(res, bodyShape)

    expect(body.items).toHaveLength(1)
    expect(body.items[0].name).toBe('Sprint 1')
    expect(body.items[0].goal).toBe('Ship the feature')
    expect(body.items[0].status).toBe('planned')
  })

  test<SprintTestContext>('handles GET /api/sprints/:id returns the sprint', async ({
    projectFixture: { projectId, slug, token },
  }) => {
    const createRes = await createSprint({ slug, token }, { projectId, name: 'Sprint 2' })
    const { id } = await readNativeJson(createRes, IdResponse)

    const res = await fetchNativeApi(`http://localhost/api/sprints/${id}`, {
      headers: authHeaders(token, slug),
    })

    expect(res.status).toBe(200)

    const sprint = await readNativeJson(res, Schema.Struct({ name: Schema.String, status: Schema.String }))

    expect(sprint.name).toBe('Sprint 2')
    expect(sprint.status).toBe('planned')
  })

  test<SprintTestContext>('handles GET /api/sprints/:id returns 404 for unknown id', async ({
    projectFixture: { slug, token },
  }) => {
    const res = await fetchNativeApi(`http://localhost/api/sprints/${await runTestEffect(fixtureUuid)}`, {
      headers: authHeaders(token, slug),
    })

    expect(res.status).toBe(404)
  })
})

describe('sprint updates and completion', () => {
  beforeEach<SprintTestContext>(seedSprintContext)

  test<SprintTestContext>('handles PATCH /api/sprints/:id updates sprint fields', async ({
    projectFixture: { projectId, slug, token },
  }) => {
    const createRes = await createSprint({ slug, token }, { projectId, name: 'Draft Sprint' })
    const { id } = await readNativeJson(createRes, IdResponse)

    const patchRes = await fetchNativeApi(`http://localhost/api/sprints/${id}`, {
      body: JSON.stringify({ goal: 'Updated goal', name: 'Sprint 1', status: 'active' }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })

    expect(patchRes.status).toBe(200)

    const getRes = await fetchNativeApi(`http://localhost/api/sprints/${id}`, {
      headers: authHeaders(token, slug),
    })
    const sprint = await readNativeJson(
      getRes,
      Schema.Struct({ goal: Schema.String, name: Schema.String, status: Schema.String }),
    )

    expect(sprint.name).toBe('Sprint 1')
    expect(sprint.status).toBe('active')
    expect(sprint.goal).toBe('Updated goal')
  })

  test<SprintTestContext>('handles POST /api/sprints/:id/complete marks active sprint completed', async ({
    projectFixture: { projectId, slug, token },
  }) => {
    const createRes = await createSprint({ slug, token }, { projectId, name: 'Active Sprint' })
    const { id } = await readNativeJson(createRes, IdResponse)

    // First make it active
    await fetchNativeApi(`http://localhost/api/sprints/${id}`, {
      body: JSON.stringify({ status: 'active' }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })

    const completeRes = await fetchNativeApi(`http://localhost/api/sprints/${id}/complete`, {
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(completeRes.status).toBe(200)

    const getRes = await fetchNativeApi(`http://localhost/api/sprints/${id}`, {
      headers: authHeaders(token, slug),
    })
    const sprint = await readNativeJson(getRes, Schema.Struct({ status: Schema.String }))

    expect(sprint.status).toBe('completed')
  })

  test<SprintTestContext>('handles POST /api/sprints/:id/complete rejects planned sprint', async ({
    projectFixture: { projectId, slug, token },
  }) => {
    const createRes = await createSprint({ slug, token }, { projectId, name: 'Planned Sprint' })
    const { id } = await readNativeJson(createRes, IdResponse)

    const completeRes = await fetchNativeApi(`http://localhost/api/sprints/${id}/complete`, {
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(completeRes.status).toBe(400)
  })

  test<SprintTestContext>('handles DELETE /api/sprints/:id removes the sprint', async ({
    projectFixture: { projectId, slug, token },
  }) => {
    const createRes = await createSprint({ slug, token }, { projectId, name: 'To delete' })
    const { id } = await readNativeJson(createRes, IdResponse)

    const deleteRes = await fetchNativeApi(`http://localhost/api/sprints/${id}`, {
      headers: authHeaders(token, slug),
      method: 'DELETE',
    })

    expect(deleteRes.status).toBe(200)

    const getRes = await fetchNativeApi(`http://localhost/api/sprints/${id}`, {
      headers: authHeaders(token, slug),
    })

    expect(getRes.status).toBe(404)
  })
})

describe('sprint issue movement', () => {
  beforeEach<SprintTestContext>(seedSprintContext)

  test<SprintTestContext>('handles POST /api/sprints/:id/move-issues bulk moves issues to sprint', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const sprintRes = await createSprint({ slug, token }, { projectId, name: 'Target Sprint' })
    const { id: sprintId } = await readNativeJson(sprintRes, IdResponse)

    const issue1 = await seedIssue(workspaceId, projectId, userId, { title: 'Issue A' })
    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Issue B' })

    const moveRes = await fetchNativeApi(`http://localhost/api/sprints/${sprintId}/move-issues`, {
      body: JSON.stringify({ issueIds: [issue1.id, issue2.id] }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(moveRes.status).toBe(200)

    const result = await readNativeJson(moveRes, Schema.Struct({ count: Schema.Number, ok: Schema.Boolean }))

    expect(result.ok).toBe(true)
    expect(result.count).toBe(2)

    // Verify issues now appear in sprint filter
    const listRes = await fetchNativeApi(`http://localhost/api/issues?sprintId=${sprintId}`, {
      headers: authHeaders(token, slug),
    })
    const pageShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ title: Schema.String })).pipe(Schema.mutable),
    })
    const page = await readNativeJson(listRes, pageShape)

    expect(page.items).toHaveLength(2)

    const titles = page.items.map((item) => item.title).toSorted()

    expect(titles).toStrictEqual(['Issue A', 'Issue B'])
  })

  test<SprintTestContext>('handles DELETE sprint leaving its issues intact without a sprint_id', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const sprintRes = await createSprint({ slug, token }, { projectId, name: 'Sprint to delete' })
    const { id: sprintId } = await readNativeJson(sprintRes, IdResponse)

    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Sprint issue' })

    const moveRes = await fetchNativeApi(`http://localhost/api/sprints/${sprintId}/move-issues`, {
      body: JSON.stringify({ issueIds: [issue.id] }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const moved = await readNativeJson(moveRes, Schema.Struct({ count: Schema.Number, ok: Schema.Boolean }))

    expect({ status: moveRes.status, moved }).toMatchObject({ status: 200, moved: { count: 1, ok: true } })

    const deleteRes = await fetchNativeApi(`http://localhost/api/sprints/${sprintId}`, {
      headers: authHeaders(token, slug),
      method: 'DELETE',
    })

    expect(deleteRes.status).toBe(200)

    const issueRes = await fetchNativeApi(`http://localhost/api/issues/${issue.id}`, {
      headers: authHeaders(token, slug),
    })

    expect(issueRes.status).toBe(200)

    const issueData = await readNativeJson(issueRes, IssueSprintResponse)

    expect(issueData.id).toBe(issue.id)
    expect(issueData).not.toHaveProperty('sprint_id')
  })
})

describe('sprint movement cache and errors', () => {
  beforeEach<SprintTestContext>(seedSprintContext)

  test<SprintTestContext>('covers PROJ-356: an immediate GET reflects the new sprint_id even after a cached read', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const sprintRes = await createSprint({ slug, token }, { projectId, name: 'Cache Target Sprint' })
    const { id: sprintId } = await readNativeJson(sprintRes, IdResponse)

    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Cache issue' })

    const before = await fetchNativeApi(`http://localhost/api/issues/${issue.id}`, {
      headers: authHeaders(token, slug),
    })

    expect(before.status).toBe(200)

    const beforeBody = await readNativeJson(before, IssueSprintResponse)

    expect(beforeBody).not.toHaveProperty('sprint_id')

    const moveRes = await fetchNativeApi(`http://localhost/api/sprints/${sprintId}/move-issues`, {
      body: JSON.stringify({ issueIds: [issue.id] }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(moveRes.status).toBe(200)

    const after = await fetchNativeApi(`http://localhost/api/issues/${issue.id}`, {
      headers: authHeaders(token, slug),
    })

    expect(after.status).toBe(200)

    const afterBody = await readNativeJson(after, Schema.Struct({ sprint_id: Schema.String }))

    expect(afterBody.sprint_id).toBe(sprintId)
  })

  test<SprintTestContext>('handles POST /api/sprints/:id/move-issues returns 404 for unknown sprint', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Orphan issue' })

    const res = await fetchNativeApi(`http://localhost/api/sprints/${await runTestEffect(fixtureUuid)}/move-issues`, {
      body: JSON.stringify({ issueIds: [issue.id] }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(404)
  })
})

/*
 * PROJ-871: moving up to 500 issues used to fire one KV `invalidate` (a subrequest) per
 * issue — 500 subrequests, 10x the free-plan cap. PROJ-863 already narrowed the per-issue
 * KV cache to rollup/customFields only (sprint_id is read live from the row on every
 * getIssue/listIssues), so that invalidation loop was invalidating a field the cache
 * doesn't hold — it's deleted outright rather than chunked/deferred.
 */
const warmIssueCache = async function warmIssueCache(
  { slug, token, workspaceId }: SprintTestContext['projectFixture'],
  issueId: string,
): Promise<void> {
  /*
   * Warm the per-issue KV cache first, so the GET after the move proves sprint_id
   * isn't served stale from it (it's read live from the row; the cache only holds
   * rollup/customFields).
   */
  const warmRes = await fetchNativeApi(`http://localhost/api/issues/${issueId}`, {
    headers: authHeaders(token, slug),
  })

  expect(warmRes.status).toBe(200)

  const issue = await readNativeJson(warmRes, IssueSprintResponse)

  expect(issue).not.toHaveProperty('sprint_id')
  await expect(env.KV.get(`issue:${workspaceId}:${issueId}`)).resolves.not.toBeNull()
}

describe('covers PROJ-871: moving many issues stays within the KV subrequest budget', () => {
  const prevApiMax = env.RATE_LIMIT_API_MAX

  beforeAll(() => {
    env.RATE_LIMIT_API_MAX = '1000'
  })

  beforeEach<SprintTestContext>(seedSprintContext)

  afterAll(() => {
    env.RATE_LIMIT_API_MAX = prevApiMax
  })

  test<SprintTestContext>('moving 500 issues succeeds within <=50 KV deletes, and a subsequent GET shows the new sprint', async ({
    projectFixture,
  }) => {
    const { projectId, slug, token, userId, workspaceId } = projectFixture
    const sprintRes = await createSprint({ slug, token }, { projectId, name: 'Bulk Target Sprint' })
    const { id: sprintId } = await readNativeJson(sprintRes, IdResponse)

    const issueIds: string[] = []
    await runIndexedInOrder(500, async (index): Promise<void> => {
      const issue = await seedIssue(workspaceId, projectId, userId, { title: `Bulk ${index}` })
      issueIds.push(issue.id)
    })

    await warmIssueCache(projectFixture, issueIds[0])
    const origDelete = env.KV.delete.bind(env.KV)
    const deleteSpy = vi.spyOn(env.KV, 'delete').mockImplementation(origDelete)

    const moveRes = await fetchNativeApi(`http://localhost/api/sprints/${sprintId}/move-issues`, {
      body: JSON.stringify({ issueIds }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const kvDeletes = deleteSpy.mock.calls.length
    vi.restoreAllMocks()

    const result = await readNativeJson(moveRes, Schema.Struct({ count: Schema.Number, ok: Schema.Boolean }))

    expect({ status: moveRes.status, result }).toMatchObject({ status: 200, result: { count: 500, ok: true } })
    expect(kvDeletes).toBeLessThanOrEqual(50)

    /*
     * The cache entry is still there (nothing invalidated it), yet the GET shows the
     * new sprint.
     */
    await expect(env.KV.get(`issue:${workspaceId}:${issueIds[0]}`)).resolves.not.toBeNull()

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${issueIds[0]}`, {
      headers: authHeaders(token, slug),
    })
    const body = await readNativeJson(getRes, Schema.Struct({ sprint_id: Schema.String }))

    expect({ status: getRes.status, sprintId: body.sprint_id }).toStrictEqual({ status: 200, sprintId })
  })
})

describe('sprint ordering and isolation', () => {
  beforeEach<SprintTestContext>(seedSprintContext)

  test<SprintTestContext>('lists multiple sprints ordered by created_at', async ({
    projectFixture: { projectId, slug, token },
  }) => {
    await createSprint({ slug, token }, { projectId, name: 'First Sprint' })
    await createSprint({ slug, token }, { projectId, name: 'Second Sprint' })
    await createSprint({ slug, token }, { projectId, name: 'Third Sprint' })

    const res = await fetchNativeApi(`http://localhost/api/sprints?projectId=${projectId}`, {
      headers: authHeaders(token, slug),
    })
    const bodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ name: Schema.String })).pipe(Schema.mutable),
    })
    const body = await readNativeJson(res, bodyShape)

    expect(body.items).toHaveLength(3)
    expect(body.items[0].name).toBe('First Sprint')
    expect(body.items[2].name).toBe('Third Sprint')
  })

  test<SprintTestContext>('sprints are scoped to workspace — cross-workspace sprint not visible', async ({
    projectFixture: { projectId, slug, token },
  }) => {
    const other = await seedFixture()
    const otherProject = await seedProject(other.workspace.id, 'OTH')

    // Create sprint in other workspace
    await fetchNativeApi(
      'http://localhost/api/sprints',
      requestOptionsWithBody(
        'POST',
        authHeaders(other.token, other.workspace.slug),
        JSON.stringify({ projectId: otherProject.id, name: 'Other Workspace Sprint' }),
      ),
    )

    // Our workspace sees none
    const res = await fetchNativeApi(`http://localhost/api/sprints?projectId=${projectId}`, {
      headers: authHeaders(token, slug),
    })
    const body = await readNativeJson(res, ItemsResponse)

    expect(body.items).toHaveLength(0)
  })
})
