import { assert } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { authHeaders, seedFixture, seedProject, seedProjectFixture } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { RecordItemsResponse, readNativeJson } from '#api/test/response-json.ts'
import { ApiResults } from '#contracts/api-results.ts'

export const callMcpTool = async function callMcpTool(
  { workspaceId, token, slug }: Pick<IssueProjectFixture, 'workspaceId' | 'token' | 'slug'>,
  params: unknown,
): Promise<{
  result?: { content: { text: string }[] }
  error?: { code?: number; message: string }
}> {
  const res = await fetchNativeApi(
    `http://localhost/mcp/${workspaceId}`,
    requestOptionsWithBody(
      'POST',
      { ...authHeaders(token, slug), 'Content-Type': 'application/json' },
      JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'tools/call', params }),
    ),
  )
  return res.json()
}

const seedOwnerProjectFixture = async function seedOwnerProjectFixture(): Promise<{
  token: string
  slug: string
  workspaceId: string
  projectId: string
}> {
  const fixture = await seedFixture({ role: 'owner' })
  const project = await seedProject(fixture.workspace.id)
  return {
    token: fixture.token,
    slug: fixture.workspace.slug,
    workspaceId: fixture.workspace.id,
    projectId: project.id,
  }
}

export interface IssueProjectFixture {
  projectId: string
  slug: string
  token: string
  userId: string
  workspaceId: string
}

export const seedScenarioFixture = async function seedScenarioFixture(): Promise<
  IssueProjectFixture & {
    listIssues: (url?: string) => Promise<{ res: Response; page: typeof ApiResults.apiListIssues.Type }>
    patch: (id: string, body: Record<string, unknown>) => Promise<Response>
  }
> {
  const { token, slug, workspaceId, userId, projectId }: IssueProjectFixture = await seedProjectFixture({
    role: 'owner',
  })

  const listIssues = async function listIssues(
    url = 'http://localhost/api/issues',
  ): Promise<{ res: Response; page: typeof ApiResults.apiListIssues.Type }> {
    const res = await fetchNativeApi(url, { headers: authHeaders(token, slug) })
    return { res, page: await readNativeJson(res, ApiResults.apiListIssues) }
  }

  /*
   * ─── PROJ-212: completed_at + date-range filters ──────────────────────────
   * The test rate limiter allows only RATE_LIMIT_API_MAX (5) API requests per
   * window, so set up state via env.DB and assert via env.DB where possible —
   * DB access bypasses both the rate limiter and the getIssue KV cache.
   */
  const patch = async function patch(id: string, body: Record<string, unknown>): Promise<Response> {
    return fetchNativeApi(`http://localhost/api/issues/${id}`, {
      body: JSON.stringify(body),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })
  }
  return { listIssues, patch, projectId, slug, token, userId, workspaceId }
}

export const reviewFieldsOf = async function reviewFieldsOf(
  id: string,
): Promise<{ in_review_at: number | null; review_bounce_count: number }> {
  const row = await env.DB.prepare('SELECT in_review_at, review_bounce_count FROM issues WHERE id = ?')
    .bind(id)
    .first<{ in_review_at: number | null; review_bounce_count: number }>()
  assert.exists(row)
  return row
}

export const seedIssueRollupFixture = async function seedIssueRollupFixture(): Promise<
  IssueProjectFixture & {
    listIssues: (url: string) => Promise<{ res: Response; page: { items: Record<string, unknown>[] } }>
  }
> {
  const { token, slug, workspaceId, userId, projectId }: IssueProjectFixture = await seedProjectFixture({
    role: 'owner',
  })

  const listIssues = async function listIssues(
    url: string,
  ): Promise<{ res: Response; page: { items: Record<string, unknown>[] } }> {
    const res = await fetchNativeApi(url, { headers: authHeaders(token, slug) })
    return { res, page: await readNativeJson(res, RecordItemsResponse) }
  }
  return { listIssues, projectId, slug, token, userId, workspaceId }
}

export const seedOwnerMcpFixture = async function seedOwnerMcpFixture(): Promise<
  Omit<IssueProjectFixture, 'userId'> & { mcpCall: (params: unknown) => ReturnType<typeof callMcpTool> }
> {
  const { token, slug, workspaceId, projectId }: Omit<IssueProjectFixture, 'userId'> = await seedOwnerProjectFixture()

  const mcpCall = async function mcpCall(params: unknown): ReturnType<typeof callMcpTool> {
    return callMcpTool({ workspaceId, token, slug }, params)
  }
  return { mcpCall, projectId, slug, token, workspaceId }
}

interface PrioritizedMcpReply {
  result?: { content: { text: string }[] }
  error?: { code: number; message: string }
}

export const seedPrioritizedMcpFixture = async function seedPrioritizedMcpFixture(): Promise<
  IssueProjectFixture & {
    callPrioritized: (args?: Record<string, unknown>) => Promise<PrioritizedMcpReply>
  }
> {
  const { token, slug, workspaceId, userId, projectId }: IssueProjectFixture = await seedProjectFixture({
    role: 'owner',
  })

  const callPrioritized = async function callPrioritized(
    args: Record<string, unknown> = {},
  ): Promise<PrioritizedMcpReply> {
    const res = await fetchNativeApi(`http://localhost/mcp/${workspaceId}`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { arguments: args, name: 'get_prioritized_issues' },
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    return res.json()
  }
  return { callPrioritized, projectId, slug, token, userId, workspaceId }
}

export const readFixtureProjectKey = async function readFixtureProjectKey(projectId: string): Promise<string> {
  const row = await env.DB.prepare('SELECT key FROM projects WHERE id = ?').bind(projectId).first<{ key: string }>()
  assert.exists(row)
  return row.key
}

export const seedIssueRefFixture = async function seedIssueRefFixture(): Promise<
  IssueProjectFixture & { projectKey: string }
> {
  const fixture = await seedProjectFixture({
    role: 'owner',
  })
  return { ...fixture, projectKey: await readFixtureProjectKey(fixture.projectId) }
}

export const callIssueFixtureMcpTool = async function callIssueFixtureMcpTool(
  { slug, token, workspaceId }: IssueProjectFixture,
  params: unknown,
): ReturnType<typeof callMcpTool> {
  return callMcpTool({ workspaceId, token, slug }, params)
}
