import { describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import {
  authHeaders,
  seedProject,
  seedIssue,
  toolError,
  seedGroupGrant,
  seedWorkspaceRoles,
  seedProjectFixture,
} from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import {
  TitleListResponse,
  readNativeJson,
  IssueTitlesResponse,
  TitleItemsResponse,
  parseNativeMcpText,
  readNativeMcpResultText,
  IdListResponse,
} from '#api/test/response-json.ts'
import { runIndexedInOrder } from '#tests/run-effect.ts'

import {
  seedScenarioFixture,
  seedIssueRefFixture,
  callIssueFixtureMcpTool,
  callMcpTool,
  seedPrioritizedMcpFixture,
} from './scenario-fixture.ts'
import type { IssueProjectFixture } from './scenario-fixture.ts'

const seedPrioritizedApiFixture = async function seedPrioritizedApiFixture(): Promise<
  IssueProjectFixture & {
    getPrioritized: (
      query?: Record<string, string>,
    ) => Promise<{ res: Response; body: { issues: { title: string }[] } }>
  }
> {
  const { token, slug, workspaceId, userId, projectId }: IssueProjectFixture = await seedProjectFixture({
    role: 'owner',
  })

  const getPrioritized = async function getPrioritized(
    query?: Record<string, string>,
  ): Promise<{ res: Response; body: { issues: { title: string }[] } }> {
    const qs = new URLSearchParams(query).toString()
    const res = await fetchNativeApi(`http://localhost/api/issues/prioritized${qs ? `?${qs}` : ''}`, {
      headers: authHeaders(token, slug),
    })
    return { res, body: await readNativeJson(res, IssueTitlesResponse) }
  }
  return { getPrioritized, projectId, slug, token, userId, workspaceId }
}

describe('issues API', () => {
  test('handles GET /api/issues/search with projectId filters to that project', async () => {
    const { projectId, slug, token, workspaceId } = await seedScenarioFixture()
    const otherProject = await seedProject(workspaceId, 'SEC')
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ body: 'shared-term', projectId, title: 'Alpha project issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({
        body: 'shared-term',
        projectId: otherProject.id,
        title: 'Beta project issue',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi(`http://localhost/api/issues/search?q=shared-term&projectId=${projectId}`, {
      headers: authHeaders(token, slug),
    })
    const results = await readNativeJson(res, TitleListResponse)

    expect(results).toHaveLength(1)
    expect(results[0].title).toBe('Alpha project issue')
  })

  test('handles GET /api/issues/search returns project fields in results', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'Field check issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi('http://localhost/api/issues/search?q=Field+check', {
      headers: authHeaders(token, slug),
    })
    const results = await readNativeJson(
      res,
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          number: Schema.Number,
          priority: Schema.String,
          project_key: Schema.String,
          status: Schema.String,
          title: Schema.String,
        }),
      ).pipe(Schema.mutable),
    )

    expect(results).toHaveLength(1)
    expect(results[0].project_key).toBe('PROJ')
    expect(results[0].status).toBeDefined()
    expect(results[0].priority).toBeDefined()
    expect(results[0].number).toBeDefined()
  })
})

describe('issues API (continued)', () => {
  test('handles GET /api/issues/search returns 400 when query is missing', async () => {
    const { slug, token } = await seedScenarioFixture()
    const res = await fetchNativeApi('http://localhost/api/issues/search', {
      headers: authHeaders(token, slug),
    })

    expect(res.status).toBe(400)
  })

  test('handles GET /api/issues/search ranks by bm25 (title+body match scores higher than body-only)', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    // Issue with the term in both title AND body — higher bm25 score
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({
        body: 'authentication flow is broken',
        projectId,
        title: 'Authentication bug',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    // Issue with the term only in body — lower bm25 score
    await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({
        body: 'unrelated to authentication',
        projectId,
        title: 'Performance regression',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi('http://localhost/api/issues/search?q=authentication', {
      headers: authHeaders(token, slug),
    })

    expect(res.status).toBe(200)

    const results = await readNativeJson(res, TitleListResponse)

    expect(results).toHaveLength(2)
    expect(results[0].title).toBe('Authentication bug')
  })
})

describe('covers PROJ-713 — write tools resolve refs/keys server-side', () => {
  test('search_issues with a visible project key returns matching results', async () => {
    const issueMcpFixture = await seedIssueRefFixture()
    const { projectId, projectKey } = issueMcpFixture
    const createRes = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { projectId, title: 'Findable via key search' },
      name: 'create_issue',
    })

    expect(createRes.error).toBeUndefined()

    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { projectId: projectKey, query: 'Findable' },
      name: 'search_issues',
    })

    expect(res.error).toBeUndefined()

    const results = parseNativeMcpText(readNativeMcpResultText(res.result), TitleItemsResponse).items

    expect(results.map((result) => result.title)).toContain('Findable via key search')
  })

  test('get_prioritized_issues with a visible project key returns results', async () => {
    const issueMcpFixture = await seedIssueRefFixture()
    const { projectId, projectKey, userId, workspaceId } = issueMcpFixture
    await seedIssue(workspaceId, projectId, userId, {
      priority: 'urgent',
      title: 'Prioritizable',
    })

    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { includeNotReady: true, projectId: projectKey },
      name: 'get_prioritized_issues',
    })

    expect(res.error).toBeUndefined()

    const { issues } = parseNativeMcpText(readNativeMcpResultText(res.result), IssueTitlesResponse)

    expect(issues.map((issue) => issue.title)).toContain('Prioritizable')
  })

  test('list_issues rejects an unrecognized param with the field name in the error', async () => {
    const issueMcpFixture = await seedIssueRefFixture()
    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { parentRef: 'PROJ-1' },
      name: 'list_issues',
    })

    expect(res.error).toBeUndefined()
    expect(toolError(res)?.code).toBe('validation')

    const err = toolError(res)

    expect(`${err?.message} ${JSON.stringify(err?.fields)} ${err?.hint}`).toContain('parentRef')
  })
})

describe('covers PROJ-931 — get_issues project visibility', () => {
  test('a member without a grant gets refs and ids from a hidden project as missing (MCP + REST)', async () => {
    const roles = await seedWorkspaceRoles()
    const granted = await seedProject(roles.workspace.id, 'SEEN')
    await seedGroupGrant(roles.workspace.id, roles.member.user.id, granted.id, 'member')
    const hiddenProject = await seedProject(roles.workspace.id, 'HIDN')
    const visible = await seedIssue(roles.workspace.id, granted.id, roles.owner.user.id, {
      title: 'Visible',
    })
    const hidden = await seedIssue(roles.workspace.id, hiddenProject.id, roles.owner.user.id, {
      title: 'Hidden',
    })
    const hiddenRef = `HIDN-${hidden.number}`
    const visibleRef = `SEEN-${visible.number}`

    const res = await callMcpTool(
      { workspaceId: roles.workspace.id, token: roles.member.token, slug: roles.workspace.slug },
      {
        arguments: { ids: [hidden.id], refs: [hiddenRef, visibleRef] },
        name: 'get_issues',
      },
    )

    expect(res.error).toBeUndefined()

    const data = parseNativeMcpText(
      readNativeMcpResultText(res.result),
      Schema.Struct({
        items: IdListResponse,
        missing: Schema.Array(Schema.String).pipe(Schema.mutable),
      }),
    )

    expect(data.items.map((item) => item.id)).toStrictEqual([visible.id])
    expect(data.missing).toStrictEqual([hiddenRef, hidden.id])

    const rest = await fetchNativeApi(
      `http://localhost/api/issues/batch?refs=${hiddenRef},${visibleRef}&ids=${hidden.id}`,
      { headers: authHeaders(roles.member.token, roles.workspace.slug) },
    )
    const restDataShape = Schema.Struct({
      items: IdListResponse,
      missing: Schema.Array(Schema.String).pipe(Schema.mutable),
    })
    const restData = await readNativeJson(rest, restDataShape)

    expect(restData.items.map((item) => item.id)).toStrictEqual([visible.id])
    expect(restData.missing).toStrictEqual([hiddenRef, hidden.id])
  })

  test('a ref whose key also exists in another workspace never resolves across workspaces', async () => {
    const mine = await seedWorkspaceRoles()
    const theirs = await seedWorkspaceRoles()
    await seedProject(mine.workspace.id, 'DUPE')
    const theirProject = await seedProject(theirs.workspace.id, 'DUPE')
    const theirIssue = await seedIssue(theirs.workspace.id, theirProject.id, theirs.owner.user.id, {
      title: 'Other tenant',
    })
    const ref = `DUPE-${theirIssue.number}`
    const res = await callMcpTool(
      { workspaceId: mine.workspace.id, token: mine.owner.token, slug: mine.workspace.slug },
      {
        arguments: { ids: [theirIssue.id], refs: [ref] },
        name: 'get_issues',
      },
    )
    const data = parseNativeMcpText(
      readNativeMcpResultText(res.result),
      Schema.Struct({
        items: Schema.Array(Schema.Unknown).pipe(Schema.mutable),
        missing: Schema.Array(Schema.String).pipe(Schema.mutable),
      }),
    )

    expect(data.items).toStrictEqual([])
    expect(data.missing).toStrictEqual([ref, theirIssue.id])
  })
})

describe('get_prioritized_issues MCP tool', () => {
  // ─── PROJ-324: projectId scoping ───────────────────────────────────────────
  test('scopes ranking to projectId, and droppedNotReady reflects only that project', async () => {
    const { callPrioritized, projectId, userId, workspaceId } = await seedPrioritizedMcpFixture()
    const otherProject = await seedProject(workspaceId, 'OTHER')
    await seedIssue(workspaceId, projectId, userId, { title: 'In target project' })
    await seedIssue(workspaceId, otherProject.id, userId, { title: 'In other project' })

    const body = await callPrioritized({ includeNotReady: true, projectId })

    expect(body.error).toBeUndefined()

    const data = parseNativeMcpText(readNativeMcpResultText(body.result), IssueTitlesResponse)
    const titles = data.issues.map((issue) => issue.title)

    expect(titles).toContain('In target project')
    expect(titles).not.toContain('In other project')
  })

  test('degrades to the ranked not-ready list when nothing passes the bar (PROJ-738)', async () => {
    const { callPrioritized, projectId, userId, workspaceId } = await seedPrioritizedMcpFixture()
    await seedIssue(workspaceId, projectId, userId, { title: 'Not ready' })

    const body = await callPrioritized()

    expect(body.error).toBeUndefined()

    const groomingStatus = Schema.Struct({ needsGrooming: Schema.optional(Schema.Boolean), title: Schema.String })
    const data = parseNativeMcpText(
      readNativeMcpResultText(body.result),
      Schema.Struct({
        degraded: Schema.optional(Schema.Boolean),
        droppedNotReady: Schema.Number,
        issues: Schema.Array(groomingStatus),
      }),
    )

    expect(data.issues.map((issue) => issue.title)).toContain('Not ready')
    expect(data.issues.find((issue) => issue.title === 'Not ready')?.needsGrooming).toBe(true)
    expect(data.droppedNotReady).toBe(1)
    expect(data.degraded).toBe(true)
  })

  test('computes droppedNotReady scoped to projectId', async () => {
    const { callPrioritized, projectId, userId, workspaceId } = await seedPrioritizedMcpFixture()
    const otherProject = await seedProject(workspaceId, 'OTHER')
    // Neither issue has a body, so both fail the definition-of-ready check.
    await seedIssue(workspaceId, projectId, userId, { title: 'Not ready in target' })
    await seedIssue(workspaceId, otherProject.id, userId, { title: 'Not ready in other' })

    const body = await callPrioritized({ projectId })

    expect(body.error).toBeUndefined()

    const data = parseNativeMcpText(
      readNativeMcpResultText(body.result),
      Schema.Struct({ droppedNotReady: Schema.Number }),
    )

    expect(data.droppedNotReady).toBe(1)
  })

  test('workspace-wide behavior (no projectId) is unchanged', async () => {
    const { callPrioritized, projectId, userId, workspaceId } = await seedPrioritizedMcpFixture()
    const otherProject = await seedProject(workspaceId, 'OTHER')
    await seedIssue(workspaceId, projectId, userId, { title: 'In target project' })
    await seedIssue(workspaceId, otherProject.id, userId, { title: 'In other project' })

    const body = await callPrioritized({ includeNotReady: true })

    expect(body.error).toBeUndefined()

    const data = parseNativeMcpText(readNativeMcpResultText(body.result), IssueTitlesResponse)
    const titles = data.issues.map((issue) => issue.title)

    expect(titles).toContain('In target project')
    expect(titles).toContain('In other project')
  })
})

describe('handles GET /api/issues/prioritized', () => {
  test('ranks higher-priority issues first', async () => {
    const { getPrioritized, projectId, userId, workspaceId } = await seedPrioritizedApiFixture()
    await seedIssue(workspaceId, projectId, userId, { priority: 'low', title: 'Low prio' })
    await seedIssue(workspaceId, projectId, userId, { priority: 'high', title: 'High prio' })

    const { res, body } = await getPrioritized({ includeNotReady: 'true' })

    expect(res.status).toBe(200)
    /*
     * Seeded low-first so a route that returned insertion order rather than the
     * service's ranking would fail here instead of passing by coincidence.
     */
    expect(body.issues.map((issue) => issue.title)).toStrictEqual(['High prio', 'Low prio'])
  })

  /*
   * Proves query-string coercion actually happens — a route that passed the raw
   * string "3" through unparsed would fail `typeof input.limit === "number"` and
   * silently fall back to the default of 10, returning all 5 seeded issues.
   */
  test('limit is honoured', async () => {
    const { getPrioritized, projectId, userId, workspaceId } = await seedPrioritizedApiFixture()
    await runIndexedInOrder(5, async (index): Promise<void> => {
      await seedIssue(workspaceId, projectId, userId, { title: `Issue ${index}` })
    })

    const { res, body } = await getPrioritized({ limit: '3', includeNotReady: 'true' })

    expect(res.status).toBe(200)
    expect(body.issues).toHaveLength(3)
  })

  test('projectId scopes results to that project', async () => {
    const { getPrioritized, projectId, userId, workspaceId } = await seedPrioritizedApiFixture()
    const otherProject = await seedProject(workspaceId, 'OTHER')
    await seedIssue(workspaceId, projectId, userId, { title: 'In target project' })
    await seedIssue(workspaceId, otherProject.id, userId, { title: 'In other project' })

    const { res, body } = await getPrioritized({ projectId, includeNotReady: 'true' })

    expect(res.status).toBe(200)

    const titles = body.issues.map((issue) => issue.title)

    expect(titles).toContain('In target project')
    expect(titles).not.toContain('In other project')
  })
})
