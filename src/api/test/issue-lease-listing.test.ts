import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedAgentLease, seedIssue, seedProject, seedProjectFixture } from './helpers.ts'
import { registerAgent, claim, prepareStaleHeartbeat } from './issue-lease-api-fixture.ts'
import type { LeaseProjectFixture } from './issue-lease-api-fixture.ts'
import { fetchNativeApi } from './native-fetch.ts'
import {
  parseNativeMcpText,
  IdResponse,
  ItemsResponse,
  RpcTextResponse,
  readNativeMcpResultText,
  readNativeJson,
} from './response-json.ts'

const byIssueBodyShape = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      agentSessionId: Schema.String,
      id: Schema.String,
      issueId: Schema.String,
      issueRef: Schema.String,
    }),
  ).pipe(Schema.mutable),
})
const byAgentBodyShape = Schema.Struct({
  items: Schema.Array(Schema.Struct({ agentSessionId: Schema.String })).pipe(Schema.mutable),
})
const byProjectKeyBodyShape = Schema.Struct({
  items: Schema.Array(Schema.Struct({ issueId: Schema.String })).pipe(Schema.mutable),
})
const defaultBodyShape = Schema.Struct({
  items: Schema.Array(Schema.Struct({ issueId: Schema.String })).pipe(Schema.mutable),
})
const staleBodyShape = Schema.Struct({
  items: Schema.Array(Schema.Struct({ issueId: Schema.String, live: Schema.Boolean })).pipe(Schema.mutable),
})
const LeaseItemsResponse = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({ id: Schema.String, issueId: Schema.String, issueRef: Schema.String, live: Schema.Boolean }),
  ).pipe(Schema.mutable),
})
const readFixtureLeases = async function readFixtureLeases(
  { token, slug, workspaceId }: LeaseProjectFixture,
  args: Record<string, unknown>,
): Promise<typeof LeaseItemsResponse.Type> {
  const res = await fetchNativeApi(`http://localhost/mcp/${workspaceId}`, {
    body: JSON.stringify({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { arguments: args, name: 'list_issue_leases' },
    }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  const rpc = await readNativeJson(res, RpcTextResponse)
  return parseNativeMcpText(readNativeMcpResultText(rpc.result), LeaseItemsResponse)
}
/*
 * PROJ-932: list_issue_leases defaults to live entries only (unreleased AND the holding
 * session is within the heartbeat TTL); includeStale restores the old unfiltered
 * behaviour; projectId scopes to one project (key or uuid); and every item carries
 * issueRef. Visibility (PROJ-316) is covered by coordination-access.test.ts, which
 * exercises this same query.
 */
// SeedProject's default key
const projectKey = 'PROJ'

describe('active lease listing', () => {
  test('excludes a lease whose session has gone stale by default; includeStale:true includes it', async () => {
    const leaseFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Stale by default' })
    const agent = await registerAgent(leaseFixture, 'stale-holder')
    await expect(claim(leaseFixture, issue.id, agent)).resolves.toHaveProperty('status', 201)
    await prepareStaleHeartbeat(agent).run()

    const withoutFlag = await readFixtureLeases(leaseFixture, { issueId: issue.id })
    expect(withoutFlag.items).toHaveLength(0)

    const withFlag = await readFixtureLeases(leaseFixture, { issueId: issue.id, includeStale: true })
    expect(withFlag.items).toHaveLength(1)
    expect(withFlag.items[0].live).toBe(false)
  })

  test('excludes a released lease regardless of includeStale', async () => {
    const leaseFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { token, slug, workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Released' })
    const agent = await registerAgent(leaseFixture, 'releaser')
    await expect(claim(leaseFixture, issue.id, agent)).resolves.toHaveProperty('status', 201)
    const response = await fetchNativeApi(`http://localhost/api/issues/${issue.id}/release`, {
      body: JSON.stringify({}),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(response.status).toBe(200)

    await expect(readFixtureLeases(leaseFixture, { issueId: issue.id })).resolves.toHaveProperty(['items', 'length'], 0)
    await expect(readFixtureLeases(leaseFixture, { issueId: issue.id, includeStale: true })).resolves.toHaveProperty(
      ['items', 'length'],
      0,
    )
  })

  test("every item carries the issue's issueRef", async () => {
    const leaseFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Ref check' })
    const agent = await registerAgent(leaseFixture, 'ref-holder')
    await expect(claim(leaseFixture, issue.id, agent)).resolves.toHaveProperty('status', 201)

    const { items } = await readFixtureLeases(leaseFixture, { issueId: issue.id })
    expect(items).toHaveLength(1)
    expect(items[0].issueRef).toBe(`${projectKey}-${issue.number}`)
  })

  /* The projectId filter must exclude a lease in a SECOND project in the SAME workspace, not just a
   * lease that happens to live in another workspace (which the plain visibility filter
   * would already have excluded, passing even with the filter absent). Leases are seeded
   * directly (bypassing the register/claim API calls) to stay well under the test
   * environment's per-token rate limit (RATE_LIMIT_API_MAX=5). */
  test("projectId filters to the granted project's lease, excluding a second same-workspace project's (by key and uuid)", async () => {
    const leaseFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { workspaceId, projectId, userId } = leaseFixture
    const otherProject = await seedProject(workspaceId, 'OTHR')

    const issueA = await seedIssue(workspaceId, projectId, userId, { title: 'In project' })
    await seedAgentLease(workspaceId, issueA.id, { name: 'a' })

    const issueB = await seedIssue(workspaceId, otherProject.id, userId, { title: 'In other' })
    await seedAgentLease(workspaceId, issueB.id, { name: 'b' })

    const byKey = await readFixtureLeases(leaseFixture, { projectId: projectKey })
    expect(byKey.items.map((item) => item.issueId)).toStrictEqual([issueA.id])

    const byUuid = await readFixtureLeases(leaseFixture, { projectId })
    expect(byUuid.items.map((item) => item.issueId)).toStrictEqual([issueA.id])
  })
})
describe('rest lease listing', () => {
  test('covers REST parity: GET /api/issues/:id/leases accepts includeStale', async () => {
    const leaseFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { token, slug, workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'REST parity' })
    const agent = await registerAgent(leaseFixture, 'rest-holder')
    await expect(claim(leaseFixture, issue.id, agent)).resolves.toHaveProperty('status', 201)
    await prepareStaleHeartbeat(agent).run()

    const defaultRes = await fetchNativeApi(`http://localhost/api/issues/${issue.id}/leases`, {
      headers: authHeaders(token, slug),
    })
    const defaultBody = await readNativeJson(defaultRes, ItemsResponse)
    expect(defaultBody.items).toHaveLength(0)

    const staleRes = await fetchNativeApi(`http://localhost/api/issues/${issue.id}/leases?includeStale=true`, {
      headers: authHeaders(token, slug),
    })
    const staleBody = await readNativeJson(staleRes, ItemsResponse)
    expect(staleBody.items).toHaveLength(1)
  })

  /*
   * PROJ-932: GET /api/issue-leases is the workspace-wide REST twin of MCP's
   * list_issue_leases (matching /api/file-claims and /api/agents), distinct from the
   * single-issue GET /api/issues/:id/leases tested above. The lease is seeded directly
   * (bypassing register/claim API calls) so the five GET calls below stay within the
   * test environment's per-token rate limit (RATE_LIMIT_API_MAX=5).
   */
  test('covers REST parity: GET /api/issue-leases accepts issueId, agentId, projectId and includeStale', async () => {
    const { token, slug, workspaceId, projectId, userId } = await seedProjectFixture({
      role: 'owner',
    })
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Workspace-wide REST' })
    const { agentSessionId: agent } = await seedAgentLease(workspaceId, issue.id, {
      name: 'workspace-rest-holder',
    })

    const byIssue = await fetchNativeApi(`http://localhost/api/issue-leases?issueId=${issue.id}`, {
      headers: authHeaders(token, slug),
    })

    const byIssueBody = await readNativeJson(byIssue, byIssueBodyShape)
    expect({
      status: byIssue.status,
      items: byIssueBody.items.map(({ issueId, issueRef }) => ({ issueId, issueRef })),
    }).toStrictEqual({ status: 200, items: [{ issueId: issue.id, issueRef: `${projectKey}-${issue.number}` }] })

    const byAgent = await fetchNativeApi(`http://localhost/api/issue-leases?agentId=${agent}`, {
      headers: authHeaders(token, slug),
    })

    const byAgentBody = await readNativeJson(byAgent, byAgentBodyShape)
    expect(byAgentBody.items.some((item) => item.agentSessionId === agent)).toBe(true)

    const byProjectKey = await fetchNativeApi(`http://localhost/api/issue-leases?projectId=${projectKey}`, {
      headers: authHeaders(token, slug),
    })

    const byProjectKeyBody = await readNativeJson(byProjectKey, byProjectKeyBodyShape)
    expect(byProjectKeyBody.items.some((item) => item.issueId === issue.id)).toBe(true)

    await prepareStaleHeartbeat(agent).run()
    const defaultRes = await fetchNativeApi('http://localhost/api/issue-leases', {
      headers: authHeaders(token, slug),
    })

    const defaultBody = await readNativeJson(defaultRes, defaultBodyShape)
    expect(defaultBody.items.some((item) => item.issueId === issue.id)).toBe(false)

    const staleRes = await fetchNativeApi('http://localhost/api/issue-leases?includeStale=true', {
      headers: authHeaders(token, slug),
    })

    const staleBody = await readNativeJson(staleRes, staleBodyShape)
    const staleItem = staleBody.items.find((item) => item.issueId === issue.id)
    expect(staleItem).toMatchObject({ live: false })
  })
})
/*
 * PROJ-932: a member without a group grant on a project must get an empty result for
 * that project's key or uuid — not just fewer results, none at all — proving the
 * projectId filter composes with (rather than bypasses) PROJ-316 visibility.
 */
describe('covers PROJ-932: list_issue_leases projectId + visibility for a non-admin member', () => {
  test("a hidden project's key or uuid returns no leases", async () => {
    const { token, slug, workspaceId, userId } = await seedProjectFixture({
      role: 'member',
    })
    const hidden = await seedProject(workspaceId, 'HIDN')
    // No seedGroupGrant for `userId` on `hidden` — it stays invisible to them.
    const hiddenIssue = await seedIssue(workspaceId, hidden.id, userId, { title: 'Hidden' })

    const agentRes = await fetchNativeApi('http://localhost/api/agents', {
      body: JSON.stringify({ name: 'hidden-holder' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const agent = await readNativeJson(agentRes, IdResponse)
    /*
     * Claiming from an owner-equivalent path isn't needed — seed the lease directly so
     * this test isn't gated on claim_issue's own access rules.
     */
    const now = currentEpochSeconds()
    await env.DB.prepare(
      `INSERT INTO issue_leases (id, workspace_id, issue_id, agent_session_id, claimed_at, released_at, release_reason)
			 VALUES (?, ?, ?, ?, ?, NULL, NULL)`,
    )
      .bind(await runTestEffect(fixtureUuid), workspaceId, hiddenIssue.id, agent.id, now)
      .run()

    const mcpLeases = async function mcpLeases(args: Record<string, unknown>): Promise<{ items: unknown[] }> {
      const res = await fetchNativeApi(`http://localhost/mcp/${workspaceId}`, {
        body: JSON.stringify({
          id: 1,
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { arguments: args, name: 'list_issue_leases' },
        }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      const rpc = await readNativeJson(res, RpcTextResponse)
      return parseNativeMcpText(readNativeMcpResultText(rpc.result), ItemsResponse)
    }

    await expect(mcpLeases({ projectId: 'HIDN' })).resolves.toHaveProperty(['items', 'length'], 0)
    await expect(mcpLeases({ projectId: hidden.id })).resolves.toHaveProperty(['items', 'length'], 0)
  })
})
