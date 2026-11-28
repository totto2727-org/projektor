import { Schema, String, Predicate } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { fetchAgentWipCap } from '#commands/issue-leases.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedAgentLease, seedFixture, seedIssue, seedProject, seedProjectFixture } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import {
  parseNativeMcpText,
  IdResponse,
  ItemsResponse,
  RpcTextResponse,
  readNativeMcpResultText,
  readNativeJson,
} from './response-json.ts'

type LeaseProjectFixture = Awaited<ReturnType<typeof seedProjectFixture>>

const registerAgent = async function registerAgent(
  { token, slug }: LeaseProjectFixture,
  name: string,
): Promise<string> {
  const res = await fetchNativeApi('http://localhost/api/agents', {
    body: JSON.stringify({ name }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  const session = await readNativeJson(res, IdResponse)
  return session.id
}

const claim = async function claim(
  { token, slug }: LeaseProjectFixture,
  issueId: string,
  agentId: string,
): Promise<Response> {
  return fetchNativeApi(`http://localhost/api/issues/${issueId}/claim`, {
    body: JSON.stringify({ agentId }),
    headers: authHeaders(token, slug),
    method: 'POST',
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

const release = async function release(
  { token, slug }: LeaseProjectFixture,
  issueId: string,
  agentId?: string,
): Promise<Response> {
  return fetchNativeApi(`http://localhost/api/issues/${issueId}/release`, {
    body: JSON.stringify(Predicate.isNotNullish(agentId) && String.isNonEmpty(agentId) ? { agentId } : {}),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
}

const prepareStaleHeartbeat = function prepareStaleHeartbeat(agentId: string, secondsAgo = 200): D1PreparedStatement {
  const stale = currentEpochSeconds() - secondsAgo
  return env.DB.prepare('UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?').bind(stale, agentId)
}

const callPrioritized = async function callPrioritized(
  { token, slug, workspaceId }: LeaseProjectFixture,
  args: Record<string, unknown>,
): Promise<{ issues: { id: string }[] }> {
  const res = await fetchNativeApi(
    `http://localhost/mcp/${workspaceId}`,
    requestOptionsWithBody(
      'POST',
      { ...authHeaders(token, slug), 'Content-Type': 'application/json' },
      JSON.stringify({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { arguments: args, name: 'get_prioritized_issues' },
      }),
    ),
  )
  const jsonShape = Schema.Struct({
    result: Schema.optional(
      Schema.Struct({ content: Schema.Array(Schema.Struct({ text: Schema.String })).pipe(Schema.mutable) }),
    ),
  })
  const json = await readNativeJson(res, jsonShape)
  const text = json.result?.content.at(0)?.text ?? '{}'
  return JSON.parse(text) as { issues: { id: string }[] }
}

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

const readFixtureLeases = async function readFixtureLeases(
  { token, slug, workspaceId }: LeaseProjectFixture,
  args: Record<string, unknown>,
) {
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
  const jsonShape = Schema.Struct({
    result: Schema.optional(
      Schema.Struct({ content: Schema.Array(Schema.Struct({ text: Schema.String })).pipe(Schema.mutable) }),
    ),
  })
  const json = await readNativeJson(res, jsonShape)
  const text = json.result?.content.at(0)?.text ?? '{}'
  return JSON.parse(text) as {
    items: { id: string; issueId: string; issueRef: string; live: boolean }[]
  }
}

describe('issue leases API (PROJ-184)', () => {
  test('claims an unleased issue', async () => {
    const leaseFixture = await seedProjectFixture()
    const { workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Claim me' })
    const agent = await registerAgent(leaseFixture, 'a1')

    const res = await claim(leaseFixture, issue.id, agent)
    expect(res.status).toBe(201)
    const lease = await readNativeJson(res, Schema.Struct({ agentSessionId: Schema.String, issueId: Schema.String }))
    expect(lease.issueId).toBe(issue.id)
    expect(lease.agentSessionId).toBe(agent)
  })

  test('rejects a second claim while the first holder is live', async () => {
    const leaseFixture = await seedProjectFixture()
    const { workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Contended' })
    const a1 = await registerAgent(leaseFixture, 'a1')
    const a2 = await registerAgent(leaseFixture, 'a2')

    const result = await claim(leaseFixture, issue.id, a1)
    expect(result.status).toBe(201)
    const res = await claim(leaseFixture, issue.id, a2)
    // ConflictError
    expect(res.status).toBe(409)
  })

  test('reclaims a lease whose holder stopped heartbeating', async () => {
    const leaseFixture = await seedProjectFixture()
    const { workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Stale holder' })
    const a1 = await registerAgent(leaseFixture, 'a1')
    const a2 = await registerAgent(leaseFixture, 'a2')

    const resolvedValue = await claim(leaseFixture, issue.id, a1)
    expect(resolvedValue.status).toBe(201)
    // Session a1 goes dark — its session is now stale, so its lease is reclaimable.
    await prepareStaleHeartbeat(a1).run()

    const res = await claim(leaseFixture, issue.id, a2)
    expect(res.status).toBe(201)
    const lease = await readNativeJson(res, Schema.Struct({ agentSessionId: Schema.String }))
    expect(lease.agentSessionId).toBe(a2)
  })

  test('refuses a claim from an agent that is not live', async () => {
    const leaseFixture = await seedProjectFixture()
    const { workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Dead claimer' })
    const a1 = await registerAgent(leaseFixture, 'a1')
    await prepareStaleHeartbeat(a1).run()

    const res = await claim(leaseFixture, issue.id, a1)
    // ValidationError — heartbeat first
    expect(res.status).toBe(400)
  })

  test('release frees the issue for another agent', async () => {
    const leaseFixture = await seedProjectFixture()
    const { workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Release me' })
    const a1 = await registerAgent(leaseFixture, 'a1')
    const a2 = await registerAgent(leaseFixture, 'a2')

    await expect(claim(leaseFixture, issue.id, a1)).resolves.toHaveProperty('status', 201)
    await expect(release(leaseFixture, issue.id)).resolves.toHaveProperty('status', 200)
    // Now claimable again.
    await expect(claim(leaseFixture, issue.id, a2)).resolves.toHaveProperty('status', 201)
  })

  test('ending an agent releases its leases', async () => {
    const leaseFixture = await seedProjectFixture()
    const { token, slug, workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'End releases' })
    const a1 = await registerAgent(leaseFixture, 'a1')
    const a2 = await registerAgent(leaseFixture, 'a2')

    await expect(claim(leaseFixture, issue.id, a1)).resolves.toHaveProperty('status', 201)
    const endRes = await fetchNativeApi(`http://localhost/api/agents/${a1}/end`, {
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(endRes.status).toBe(200)

    // The lease for a1 was released on end → a2 can claim.
    await expect(claim(leaseFixture, issue.id, a2)).resolves.toHaveProperty('status', 201)
  })

  test('handles GET /:id/leases lists the active lease with a live flag', async () => {
    const leaseFixture = await seedProjectFixture()
    const { token, slug, workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Listed' })
    const a1 = await registerAgent(leaseFixture, 'a1')
    await claim(leaseFixture, issue.id, a1)

    const res = await fetchNativeApi(`http://localhost/api/issues/${issue.id}/leases`, {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(200)
    const bodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ agentSessionId: Schema.String, live: Schema.Boolean })).pipe(Schema.mutable),
    })
    const body = await readNativeJson(res, bodyShape)
    expect(body.items).toHaveLength(1)
    expect(body.items[0].agentSessionId).toBe(a1)
    expect(body.items[0].live).toBe(true)
  })

  test('workspace isolation: cannot claim an issue from another workspace', async () => {
    const { workspaceId, projectId, userId } = await seedProjectFixture()
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Mine' })
    const other = await seedFixture()
    const otherAgentRes = await fetchNativeApi(
      'http://localhost/api/agents',
      requestOptionsWithBody(
        'POST',
        authHeaders(other.token, other.workspace.slug),
        JSON.stringify({ name: 'intruder' }),
      ),
    )
    const otherAgent = await readNativeJson(otherAgentRes, IdResponse)

    const res = await fetchNativeApi(
      `http://localhost/api/issues/${issue.id}/claim`,
      requestOptionsWithBody(
        'POST',
        authHeaders(other.token, other.workspace.slug),
        JSON.stringify({ agentId: otherAgent.id }),
      ),
    )
    // Issue not found in the intruder's workspace
    expect(res.status).toBe(404)
  })
})

describe('get_prioritized_issues excludeClaimed (PROJ-184)', () => {
  test('excludes live-leased issues only when excludeClaimed is true', async () => {
    const leaseFixture = await seedProjectFixture()
    const { token, slug, workspaceId, projectId, userId } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { priority: 'high', title: 'A' })
    const currentIssue = await seedIssue(workspaceId, projectId, userId, { priority: 'high', title: 'B' })

    const agentRes = await fetchNativeApi('http://localhost/api/agents', {
      body: JSON.stringify({ name: 'worker' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const agent = await readNativeJson(agentRes, IdResponse)
    await fetchNativeApi(`http://localhost/api/issues/${issue.id}/claim`, {
      body: JSON.stringify({ agentId: agent.id }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const withoutFlag = await callPrioritized(leaseFixture, { limit: 50, includeNotReady: true })
    expect(withoutFlag.issues.map((selectedIssue) => selectedIssue.id).toSorted()).toStrictEqual(
      [issue.id, currentIssue.id].toSorted(),
    )

    const withFlag = await callPrioritized(leaseFixture, {
      limit: 50,
      excludeClaimed: true,
      includeNotReady: true,
    })
    const ids = withFlag.issues.map((selectedIssue) => selectedIssue.id)
    expect(ids).toContain(currentIssue.id)
    expect(ids).not.toContain(issue.id)
  })
})

describe('claim_issue agent WIP limit (PROJ-253)', () => {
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
})

/*
 * PROJ-932: list_issue_leases defaults to live entries only (unreleased AND the holding
 * session is within the heartbeat TTL); includeStale restores the old unfiltered
 * behaviour; projectId scopes to one project (key or uuid); and every item carries
 * issueRef. Visibility (PROJ-316) is covered by coordination-access.test.ts, which
 * exercises this same query.
 */
describe('covers PROJ-932: list_issue_leases live-only default', () => {
  // SeedProject's default key
  const projectKey = 'PROJ'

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
    expect(byIssue.status).toBe(200)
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
    const byIssueBody = await readNativeJson(byIssue, byIssueBodyShape)
    expect(byIssueBody.items).toHaveLength(1)
    expect(byIssueBody.items[0].issueId).toBe(issue.id)
    expect(byIssueBody.items[0].issueRef).toBe(`${projectKey}-${issue.number}`)

    const byAgent = await fetchNativeApi(`http://localhost/api/issue-leases?agentId=${agent}`, {
      headers: authHeaders(token, slug),
    })
    const byAgentBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ agentSessionId: Schema.String })).pipe(Schema.mutable),
    })
    const byAgentBody = await readNativeJson(byAgent, byAgentBodyShape)
    expect(byAgentBody.items.some((item) => item.agentSessionId === agent)).toBe(true)

    const byProjectKey = await fetchNativeApi(`http://localhost/api/issue-leases?projectId=${projectKey}`, {
      headers: authHeaders(token, slug),
    })
    const byProjectKeyBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ issueId: Schema.String })).pipe(Schema.mutable),
    })
    const byProjectKeyBody = await readNativeJson(byProjectKey, byProjectKeyBodyShape)
    expect(byProjectKeyBody.items.some((item) => item.issueId === issue.id)).toBe(true)

    await prepareStaleHeartbeat(agent).run()
    const defaultRes = await fetchNativeApi('http://localhost/api/issue-leases', {
      headers: authHeaders(token, slug),
    })
    const defaultBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ issueId: Schema.String })).pipe(Schema.mutable),
    })
    const defaultBody = await readNativeJson(defaultRes, defaultBodyShape)
    expect(defaultBody.items.some((item) => item.issueId === issue.id)).toBe(false)

    const staleRes = await fetchNativeApi('http://localhost/api/issue-leases?includeStale=true', {
      headers: authHeaders(token, slug),
    })
    const staleBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ issueId: Schema.String, live: Schema.Boolean })).pipe(Schema.mutable),
    })
    const staleBody = await readNativeJson(staleRes, staleBodyShape)
    const staleItem = staleBody.items.find((item) => item.issueId === issue.id)
    expect(staleItem).toBeDefined()
    expect(staleItem?.live).toBe(false)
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
      const jsonShape = Schema.Struct({
        result: Schema.optional(
          Schema.Struct({ content: Schema.Array(Schema.Struct({ text: Schema.String })).pipe(Schema.mutable) }),
        ),
      })
      const json = await readNativeJson(res, jsonShape)
      const text = readNativeMcpResultText(json.result)
      return JSON.parse(text) as { items: unknown[] }
    }

    await expect(mcpLeases({ projectId: 'HIDN' })).resolves.toHaveProperty(['items', 'length'], 0)
    await expect(mcpLeases({ projectId: hidden.id })).resolves.toHaveProperty(['items', 'length'], 0)
  })
})
