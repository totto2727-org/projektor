import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedIssue, seedProject, seedProjectFixture } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import {
  IssueTitlesResponse,
  parseNativeMcpText,
  readNativeJson,
  readNativeMcpResultText,
} from '#api/test/response-json.ts'
import { runIndexedInOrder } from '#tests/run-effect.ts'

import { seedPrioritizedMcpFixture } from './scenario-fixture.ts'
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
    query: Record<string, string> = {},
  ): Promise<{ res: Response; body: { issues: { title: string }[] } }> {
    const qs = new URLSearchParams(query).toString()
    const res = await fetchNativeApi(`http://localhost/api/issues/prioritized${qs ? `?${qs}` : ''}`, {
      headers: authHeaders(token, slug),
    })
    return { res, body: await readNativeJson(res, IssueTitlesResponse) }
  }
  return { getPrioritized, projectId, slug, token, userId, workspaceId }
}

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
