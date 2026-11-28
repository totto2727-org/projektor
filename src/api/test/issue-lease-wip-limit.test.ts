import { Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { fetchAgentWipCap } from '#commands/issue-leases.ts'
import { drizzle, schema } from '#db'
import { runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedIssue, seedProjectFixture } from './helpers.ts'
import { registerAgent, claim } from './issue-lease-api-fixture.ts'
import type { LeaseProjectFixture } from './issue-lease-api-fixture.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { parseNativeMcpText, IdResponse, RpcTextResponse, readNativeJson } from './response-json.ts'

/*
 * Under a WIP cap of 1: registers an agent, seeds two issues, and asserts the first
 * claim succeeds while the second is rejected as over-cap.
 */
const expectWipCapBlocksSecondClaim = async function expectWipCapBlocksSecondClaim(
  leaseFixture: LeaseProjectFixture,
): Promise<void> {
  const { workspaceId, projectId, userId } = leaseFixture
  const agent = await registerAgent(leaseFixture, 'worker')
  const [first, second] = await Promise.all([
    seedIssue(workspaceId, projectId, userId, { title: 'First' }),
    seedIssue(workspaceId, projectId, userId, { title: 'Second' }),
  ])

  await expect(claim(leaseFixture, first.id, agent)).resolves.toHaveProperty('status', 201)
  const res = await claim(leaseFixture, second.id, agent)
  expect(res.status).toBe(409)
}

const patchStatus = async function patchStatus(
  { token, slug }: LeaseProjectFixture,
  id: string,
  { status, completionReport }: Readonly<{ status: string; completionReport?: object }>,
): Promise<Response> {
  return fetchNativeApi(`http://localhost/api/issues/${id}`, {
    body: JSON.stringify(completionReport ? { status, completionReport } : { status }),
    headers: authHeaders(token, slug),
    method: 'PATCH',
  })
}

const claimIssuesWithinLimit = async function claimIssuesWithinLimit(
  fixture: LeaseProjectFixture,
  agent: string,
  issues: Readonly<{ id: string }[]>,
): Promise<void> {
  await runInOrder(issues, async (issue): Promise<void> => {
    await expect(claim(fixture, issue.id, agent)).resolves.toHaveProperty('status', 201)
  })
}

describe('claim limits and concurrent requests', () => {
  test('blocks the 4th concurrent agent-held lease at the default cap of 3', async () => {
    const leaseFixture = await seedProjectFixture({ role: 'owner' })
    const { workspaceId, projectId, userId } = leaseFixture
    const agent = await registerAgent(leaseFixture, 'worker')
    const issues = await Promise.all(
      Array.from({ length: 4 }, async (_value, index) =>
        seedIssue(workspaceId, projectId, userId, { title: `Issue ${index}` }),
      ),
    )

    await claimIssuesWithinLimit(leaseFixture, agent, issues.slice(0, 3))

    const res = await claim(leaseFixture, issues[3].id, agent)
    expect(res.status).toBe(409)
    const body = await readNativeJson(res, Schema.Struct({ error: Schema.optional(Schema.String) }))
    expect(JSON.stringify(body)).toMatch(/WIP limit/iu)
  })

  /*
   * PROJ-624: the Nth claim (at the cap) must succeed and the (N+1)th must be
   * rejected with an error that names the actual configured cap — read from
   * fetchAgentWipCap (exported), not retyped as a literal, so the assertion
   * stays honest if DEFAULT_AGENT_WIP_LIMIT ever changes.
   */
  test('covers PROJ-624: claim at the cap succeeds; the (cap+1)th is rejected and the error names the cap', async () => {
    const leaseFixture = await seedProjectFixture({ role: 'owner' })
    const { workspaceId, projectId, userId } = leaseFixture
    const orm = drizzle(env.DB, { schema })
    const cap = await fetchAgentWipCap(
      orm,
      { db: env.DB, kv: env.KV, r2: env.R2, workspaceId, userId, role: 'owner' },
      projectId,
    )

    const agent = await registerAgent(leaseFixture, 'worker')
    const issues = await Promise.all(
      Array.from({ length: cap + 1 }, async (_value, index) =>
        seedIssue(workspaceId, projectId, userId, { title: `Cap ${index}` }),
      ),
    )

    await claimIssuesWithinLimit(leaseFixture, agent, issues.slice(0, cap))

    const res = await claim(leaseFixture, issues[cap].id, agent)
    expect(res.status).toBe(409)
    const body = await readNativeJson(res, Schema.Struct({ error: Schema.optional(Schema.String) }))
    /*
     * Anchored to the phrase, not a bare `toContain(String(cap))`: the message
     * also lists `cap` held issue UUIDs, and a single digit occurs in those by
     * chance often enough that the loose form passes even if the cap is dropped.
     */
    expect(body.error).toMatch(new RegExp(`WIP limit reached \\(${cap}\\)`, 'u'))
  })
})

describe('auditing and enforcing concurrent claims', () => {
  test('records a wip_cap_denials event when a claim is rejected over-cap (PROJ-342)', async () => {
    const leaseFixture = await seedProjectFixture({ role: 'owner' })
    const { workspaceId, projectId, userId } = leaseFixture
    const agent = await registerAgent(leaseFixture, 'worker')
    const issues = await Promise.all(
      Array.from({ length: 4 }, async (_value, index) =>
        seedIssue(workspaceId, projectId, userId, { title: `Denial ${index}` }),
      ),
    )

    await claimIssuesWithinLimit(leaseFixture, agent, issues.slice(0, 3))

    await expect(claim(leaseFixture, issues[3].id, agent)).resolves.toHaveProperty('status', 409)

    const row = await env.DB.prepare(
      'SELECT project_id, issue_id, agent_session_id FROM wip_cap_denials WHERE workspace_id = ?',
    )
      .bind(workspaceId)
      .first<{ project_id: string; issue_id: string; agent_session_id: string }>()

    expect(row).not.toBeNull()
    expect(row?.project_id).toBe(projectId)
    expect(row?.issue_id).toBe(issues[3].id)
    expect(row?.agent_session_id).toBe(agent)
  })

  test('covers TOCTOU: N concurrent claims never push a project over the cap (PROJ-290)', async () => {
    const leaseFixture = await seedProjectFixture({ role: 'owner' })
    const { workspaceId, projectId, userId } = leaseFixture
    const agent = await registerAgent(leaseFixture, 'worker')
    const issues = await Promise.all(
      Array.from({ length: 8 }, async (_value, index) =>
        seedIssue(workspaceId, projectId, userId, { title: `C${index}` }),
      ),
    )

    /*
     * Fire all claims at once: the read-then-insert bug let several each see cap-1
     * and all proceed. The guarded INSERT must let at most `cap` (default 3) win.
     */
    const results = await Promise.all(issues.map(async (iss) => claim(leaseFixture, iss.id, agent)))
    const granted = results.filter((response) => response.status === 201).length
    expect(granted).toBeLessThanOrEqual(3)

    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM issue_leases il JOIN issues i ON i.id = il.issue_id
			 WHERE il.released_at IS NULL AND i.project_id = ?`,
    )
      .bind(projectId)
      .first<{ n: number }>()
    assert.exists(row)
    expect(row.n).toBeLessThanOrEqual(3)
  })
})
describe('project-specific WIP limits', () => {
  test("respects a project's own agent_wip_limit override", async () => {
    const leaseFixture = await seedProjectFixture({ role: 'owner' })
    const { token, slug, projectId } = leaseFixture
    const patchRes = await fetchNativeApi(`http://localhost/api/projects/${projectId}`, {
      body: JSON.stringify({ agentWipLimit: 1 }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })
    expect(patchRes.status).toBe(200)

    await expectWipCapBlocksSecondClaim(leaseFixture)
  })

  // --- REST/MCP parity (PROJ-301) ---

  test('covers MCP parity: update_project sets agent_wip_limit the same as REST PATCH', async () => {
    const leaseFixture = await seedProjectFixture({ role: 'owner' })
    const { token, slug, workspaceId, projectId } = leaseFixture
    const mcpRes = await fetchNativeApi(`http://localhost/mcp/${workspaceId}`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { arguments: { id: projectId, agentWipLimit: 1 }, name: 'update_project' },
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(mcpRes.status).toBe(200)

    await expectWipCapBlocksSecondClaim(leaseFixture)
  })

  test('covers MCP parity: create_project sets agent_wip_limit the same as REST create', async () => {
    const leaseFixture = await seedProjectFixture({ role: 'owner' })
    const { token, slug, workspaceId, userId } = leaseFixture
    const mcpRes = await fetchNativeApi(`http://localhost/mcp/${workspaceId}`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: {
          arguments: { name: 'MCP WIP Project', key: 'MCPWIP', agentWipLimit: 1 },
          name: 'create_project',
        },
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(mcpRes.status).toBe(200)
    const body = await readNativeJson(mcpRes, RpcTextResponse)
    const created = parseNativeMcpText(body.result.content[0].text, IdResponse)

    const agent = await registerAgent(leaseFixture, 'worker2')
    const [first, second] = await Promise.all([
      seedIssue(workspaceId, created.id, userId, { title: 'First' }),
      seedIssue(workspaceId, created.id, userId, { title: 'Second' }),
    ])

    await expect(claim(leaseFixture, first.id, agent)).resolves.toHaveProperty('status', 201)
    const res = await claim(leaseFixture, second.id, agent)
    expect(res.status).toBe(409)
  })
})
/*
 * PROJ-928: moving an issue to done/cancelled releases its lease (release_reason
 * "issue_closed") so a closed issue doesn't keep blocking the fleet's WIP cap on a
 * lease no one is still working.
 */
describe('covers PROJ-928: issue close releases its lease', () => {
  // An issue an agent held a lease on requires a completion report to close as done.
  const REPORT = { summary: 'Done', verification: 'pnpm test' }

  test('marking a leased issue done releases its lease', async () => {
    const leaseFixture = await seedProjectFixture({ role: 'owner' })
    const { workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Closes done' })
    const a1 = await registerAgent(leaseFixture, 'a1')
    await expect(claim(leaseFixture, issue.id, a1)).resolves.toHaveProperty('status', 201)

    await expect(
      patchStatus(leaseFixture, issue.id, { completionReport: REPORT, status: 'done' }),
    ).resolves.toHaveProperty('status', 200)

    const leases = await env.DB.prepare(
      'SELECT release_reason FROM issue_leases WHERE issue_id = ? AND released_at IS NOT NULL',
    )
      .bind(issue.id)
      .first<{ release_reason: string }>()
    expect(leases?.release_reason).toBe('issue_closed')

    // Freed for another agent to pick up (e.g. reopened and reworked).
    const a2 = await registerAgent(leaseFixture, 'a2')
    await expect(claim(leaseFixture, issue.id, a2)).resolves.toHaveProperty('status', 201)
  })

  test('marking a leased issue cancelled releases its lease', async () => {
    const leaseFixture = await seedProjectFixture({ role: 'owner' })
    const { workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Closes cancelled' })
    const a1 = await registerAgent(leaseFixture, 'a1')
    await expect(claim(leaseFixture, issue.id, a1)).resolves.toHaveProperty('status', 201)

    await expect(patchStatus(leaseFixture, issue.id, { status: 'cancelled' })).resolves.toHaveProperty('status', 200)

    const a2 = await registerAgent(leaseFixture, 'a2')
    await expect(claim(leaseFixture, issue.id, a2)).resolves.toHaveProperty('status', 201)
  })

  test('a non-status update of a done issue does not disturb a newer lease', async () => {
    const leaseFixture = await seedProjectFixture({ role: 'owner' })
    const { token, slug, workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Already done' })
    await expect(patchStatus(leaseFixture, issue.id, { status: 'done' })).resolves.toHaveProperty('status', 200)

    // A fresh lease claimed after the issue was already closed (e.g. reopened work).
    const a1 = await registerAgent(leaseFixture, 'a1')
    await expect(claim(leaseFixture, issue.id, a1)).resolves.toHaveProperty('status', 201)

    const res = await fetchNativeApi(`http://localhost/api/issues/${issue.id}`, {
      body: JSON.stringify({ title: 'Renamed' }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })
    expect(res.status).toBe(200)

    const leases = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM issue_leases WHERE issue_id = ? AND released_at IS NULL',
    )
      .bind(issue.id)
      .first<{ n: number }>()
    expect(leases?.n).toBe(1)
  })
})
