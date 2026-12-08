import { describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { authHeaders, seedFixture, seedIssue, seedProjectFixture } from './helpers.ts'
import { registerAgent, claim, release, prepareStaleHeartbeat } from './issue-lease-api-fixture.ts'
import type { LeaseProjectFixture } from './issue-lease-api-fixture.ts'
import { fetchNativeApi, requestOptionsWithBody, nativeMcpRequest } from './native-fetch.ts'
import {
  parseNativeMcpText,
  IdListResponse,
  IdResponse,
  RpcTextResponse,
  readNativeMcpResultText,
  readNativeJson,
} from './response-json.ts'

const callPrioritized = async function callPrioritized(
  { token, slug, workspaceId }: LeaseProjectFixture,
  args: Record<string, unknown>,
): Promise<{ issues: { id: string }[] }> {
  const res = await fetchNativeApi(
    `http://localhost/mcp/${workspaceId}`,
    nativeMcpRequest(
      'tools/call',
      { arguments: args, name: 'get_prioritized_issues' },
      { ...authHeaders(token, slug), 'Content-Type': 'application/json' },
    ),
  )
  const rpc = await readNativeJson(res, RpcTextResponse)
  return parseNativeMcpText(readNativeMcpResultText(rpc.result), Schema.Struct({ issues: IdListResponse }))
}

describe('acquiring and releasing leases', () => {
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
    expect(lease).not.toHaveProperty('releasedAt')
    expect(lease).not.toHaveProperty('releaseReason')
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
})

describe('lease release', () => {
  test('a malformed release leaves the existing lease active', async () => {
    const leaseFixture = await seedProjectFixture()
    const { workspaceId, projectId, userId, token, slug } = leaseFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Retain the lease' })
    const agent = await registerAgent(leaseFixture, 'a1')
    const headers = authHeaders(token, slug)
    const leaseUrl = `http://localhost/api/issues/${issue.id}`

    await expect(claim(leaseFixture, issue.id, agent)).resolves.toHaveProperty('status', 201)

    const malformedRelease = await fetchNativeApi(`${leaseUrl}/release`, {
      body: 'null',
      headers,
      method: 'POST',
    })

    expect(malformedRelease.status).toBe(400)

    const res = await fetchNativeApi(`${leaseUrl}/leases`, { headers })

    expect(res.status).toBe(200)

    const shape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ agentSessionId: Schema.String, live: Schema.Boolean })),
    })
    const { items } = await readNativeJson(res, shape)

    expect(items.map(({ agentSessionId, live }) => ({ agentSessionId, live }))).toStrictEqual([
      { agentSessionId: agent, live: true },
    ])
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
})

describe('lease lookup and workspace access', () => {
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
