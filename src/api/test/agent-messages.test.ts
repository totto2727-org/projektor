import { Predicate, Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'

import { env } from './fixture-api.ts'
import {
  authHeaders,
  hashToken,
  seedAgentLease,
  seedFixture,
  seedIssue,
  seedIssueFixture,
  seedProject,
  seedToken,
  toolError,
} from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import {
  JsonRecordResponse,
  MessageBodiesResponse,
  IdResponse,
  parseNativeMcpText,
  RpcTextResponse,
  readNativeJson,
} from './response-json.ts'

type AgentMessagesFixture = Awaited<ReturnType<typeof seedIssueFixture>> &
  Readonly<{
    listMessages: (params?: Record<string, string>, bearerToken?: string, workspaceSlug?: string) => Promise<Response>
    mcpCall: (method: string, args: Record<string, unknown>, bearerToken?: string) => Promise<Response>
    ownSession: (id: string) => Promise<void>
    postMessage: (body: Record<string, unknown>, bearerToken?: string, workspaceSlug?: string) => Promise<Response>
  }>

const MessagePageResponse = Schema.Struct({
  ...MessageBodiesResponse.fields,
  nextCursor: Schema.Union([Schema.String, Schema.Null]),
})

const OptionalMessageResult = Schema.Struct({
  error: Schema.optional(Schema.Struct({ message: Schema.String })),
  result: Schema.optional(RpcTextResponse.fields.result),
})

const readOptionalMessageResult = function readOptionalMessageResult(
  body: typeof OptionalMessageResult.Type,
): typeof MessageBodiesResponse.Type {
  return parseNativeMcpText(body.result?.content[0].text ?? '{}', MessageBodiesResponse)
}

const seedAgentMessagesFixture = async function seedAgentMessagesFixture(): Promise<AgentMessagesFixture> {
  const fixture = await seedIssueFixture()
  const { slug, token, workspaceId } = fixture

  const postMessage = async function postMessage(
    body: Record<string, unknown>,
    bearerToken = token,
    workspaceSlug = slug,
  ): Promise<Response> {
    return fetchNativeApi('http://localhost/api/agent-messages', {
      body: JSON.stringify(body),
      headers: authHeaders(bearerToken, workspaceSlug),
      method: 'POST',
    })
  }

  const listMessages = async function listMessages(
    params: Record<string, string> = {},
    bearerToken = token,
    workspaceSlug = slug,
  ): Promise<Response> {
    const qs = new URLSearchParams(params).toString()
    return fetchNativeApi(`http://localhost/api/agent-messages${qs ? `?${qs}` : ''}`, {
      headers: authHeaders(bearerToken, workspaceSlug),
    })
  }

  const mcpCall = async function mcpCall(
    method: string,
    args: Record<string, unknown>,
    bearerToken = token,
  ): Promise<Response> {
    return fetchNativeApi(
      `http://localhost/mcp/${workspaceId}`,
      requestOptionsWithBody(
        'POST',
        {
          Authorization: `Bearer ${bearerToken}`,
          'X-Workspace-Slug': slug,
          'Content-Type': 'application/json',
        },
        JSON.stringify({
          id: 1,
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { arguments: args, name: method },
        }),
      ),
    )
  }

  const ownSession = async function ownSession(id: string): Promise<void> {
    await env.DB.prepare(`UPDATE agent_sessions SET credential_id =
      (SELECT id FROM api_tokens WHERE token_hash = ?) WHERE id = ?`)
      .bind(await hashToken(token), id)
      .run()
  }

  return { ...fixture, listMessages, mcpCall, ownSession, postMessage }
}

const heartbeatOf = async function heartbeatOf(id: string): Promise<number> {
  const row = await env.DB.prepare('SELECT last_heartbeat_at FROM agent_sessions WHERE id = ?')
    .bind(id)
    .first<{ last_heartbeat_at: number }>()
  assert.exists(row)
  return row.last_heartbeat_at
}

const postThreeMessages = async function postThreeMessages(
  { postMessage }: AgentMessagesFixture,
  scope: string,
): Promise<void> {
  // Post 3 messages so we can page with limit=2
  const r1 = await postMessage({ scope, body: 'message one' })
  expect(r1.status).toBe(201)
  const r2 = await postMessage({ scope, body: 'message two' })
  expect(r2.status).toBe(201)
  const res3 = await postMessage({ scope, body: 'message three' })
  const msg3 = await readNativeJson(
    res3,
    Schema.Struct({ body: Schema.String, id: Schema.String, scope: Schema.String }),
  )
  expect({ status: res3.status, body: msg3.body, scope: msg3.scope }).toStrictEqual({
    status: 201,
    body: 'message three',
    scope,
  })
}
const verifyMcpPagination = async function verifyMcpPagination(
  { mcpCall, workspaceId, userId }: AgentMessagesFixture,
  scope: string,
): Promise<void> {
  // Verify via MCP
  const token4 = await seedToken(workspaceId, userId)
  const mcpRes = await mcpCall('list_messages', { scope }, token4)
  const mcpBody = await readNativeJson(mcpRes, RpcTextResponse)
  const mcpData = parseNativeMcpText(mcpBody.result.content[0].text, MessageBodiesResponse)
  expect({ status: mcpRes.status, count: mcpData.items.length }).toStrictEqual({ status: 200, count: 3 })

  /*
   * PROJ-920: MCP paging round-trip — page 1's nextCursor (a "createdAt:id" string)
   * must be accepted back by the argument validator.
   */
  const token5 = await seedToken(workspaceId, userId)
  const p1Res = await mcpCall('list_messages', { scope, limit: 2 }, token5)
  const p1Body = await readNativeJson(p1Res, RpcTextResponse)
  const p1 = parseNativeMcpText(
    p1Body.result.content[0].text,
    Schema.Struct({ nextCursor: Schema.Union([Schema.String, Schema.Null]) }),
  )
  expect(p1.nextCursor).toSatisfy(Predicate.isString)
  const p2Res = await mcpCall('list_messages', { scope, limit: 2, cursor: p1.nextCursor }, token5)
  const p2Body = await readNativeJson(p2Res, OptionalMessageResult)
  const p2 = readOptionalMessageResult(p2Body)
  expect({ rpcError: p2Body.error, messages: p2.items.map((item) => item.body) }).toStrictEqual({
    rpcError: undefined,
    messages: ['message three'],
  })
}
const startContendedClaim = async function startContendedClaim(
  { mcpCall }: AgentMessagesFixture,
  issueId: string,
  scope: string,
): Promise<{ agent1: { id: string }; agent2: { id: string } }> {
  // Phase 1 (token): register agents, claim, conflict, post message
  const agent1Res = await mcpCall('register_agent', { name: 'agent-one' })
  expect(agent1Res.status).toBe(200)
  const a1Body = await readNativeJson(agent1Res, RpcTextResponse)
  const agent1 = parseNativeMcpText(a1Body.result.content[0].text, IdResponse)

  const agent2Res = await mcpCall('register_agent', { name: 'agent-two' })
  expect(agent2Res.status).toBe(200)
  const a2Body = await readNativeJson(agent2Res, RpcTextResponse)
  const agent2 = parseNativeMcpText(a2Body.result.content[0].text, IdResponse)

  // Agent 1 claims path A
  const claimRes = await mcpCall('claim_files', { issueId, agentId: agent1.id, paths: ['src/coord.ts'] })

  const claimBody = await readNativeJson(claimRes, RpcTextResponse)
  expect({
    status: claimRes.status,
    claim: parseNativeMcpText(claimBody.result.content[0].text, JsonRecordResponse),
  }).toMatchObject({
    status: 200,
    claim: {
      created: [{ path: 'src/coord.ts' }],
    },
  })

  // Agent 2 tries to claim path A without force — expect conflict
  const conflictRes = await mcpCall('claim_files', {
    issueId,
    agentId: agent2.id,
    paths: ['src/coord.ts'],
    force: false,
  })
  const conflictBody = await readNativeJson(conflictRes, Schema.Struct({ error: Schema.optional(Schema.Unknown) }))
  expect({
    status: conflictRes.status,
    rpcError: conflictBody.error,
    toolCode: toolError(conflictBody)?.code,
  }).toStrictEqual({ status: 200, rpcError: undefined, toolCode: 'conflict' })

  // Agent 2 posts a message to the issue channel
  const postMsgRes = await mcpCall('post_message', {
    scope,
    agentId: agent2.id,
    body: 'agent2 needs src/coord.ts — can you release?',
  })
  expect(postMsgRes.status).toBe(200)

  return { agent1, agent2 }
}
const verifyForcedClaim = async function verifyForcedClaim(
  { mcpCall, token, userId, projectId, workspaceId }: AgentMessagesFixture,
  agent2: { id: string },
): Promise<void> {
  // Phase 3 (token3): agent2 force-claims path B; assert override notice in list_messages
  await resetRateLimits()
  const token3 = token
  const issue3 = await seedIssue(workspaceId, projectId, userId, { title: 'Force Issue' })

  const forceRes = await mcpCall(
    'claim_files',
    { issueId: issue3.id, agentId: agent2.id, paths: ['src/forced.ts'], force: true },
    token3,
  )
  const forceBody = await readNativeJson(forceRes, RpcTextResponse)
  const forceData = parseNativeMcpText(
    forceBody.result.content[0].text,
    Schema.Struct({ overridden: Schema.Array(Schema.Unknown).pipe(Schema.mutable) }),
  )
  expect({ status: forceRes.status, overridden: forceData.overridden.length }).toStrictEqual({
    status: 200,
    overridden: 1,
  })

  // The force-override notice should appear in the issue3 scope channel (Epic B wiring)
  const noticeScope = `issue:${issue3.id}`
  const noticeRes = await mcpCall('list_messages', { scope: noticeScope }, token3)
  expect(noticeRes.status).toBe(200)
  const noticeBody = await readNativeJson(noticeRes, RpcTextResponse)
  const noticeData = parseNativeMcpText(noticeBody.result.content[0].text, MessageBodiesResponse)
  expect(
    noticeData.items.some((item) => item.body.includes('force-claimed') && item.body.includes('src/forced.ts')),
  ).toBe(true)
}

const CreatedClaim = Schema.Struct({ issueId: Schema.String })
const CreatedClaimsResponse = Schema.Struct({ created: Schema.Array(CreatedClaim) })
describe('agent Messages API', () => {
  /*
   * C1: post_message to issue scope; list_messages returns it; cursor pagination stable
   * token: POST×3 (3/5); token2: GET all (1/5) + GET page2 (2/5); token3: GET page1 (1/5); token4: MCP (1/5)
   */
  test('c1: post_message({scope:issue}) and list_messages with cursor pagination (no dupes/gaps)', async () => {
    const fixture = await seedAgentMessagesFixture()
    const { issueId, listMessages, slug, userId, workspaceId } = fixture
    const scope = `issue:${issueId}`

    await postThreeMessages(fixture, scope)
    // Use token2 for list operations — verify all 3 are visible, then grab page 2
    const token2 = await seedToken(workspaceId, userId)

    // Confirm all 3 messages land in the scope before testing pagination
    const allRes = await listMessages({ scope }, token2, slug)
    const all = await readNativeJson(allRes, MessagePageResponse)
    expect({ status: allRes.status, count: all.items.length }).toStrictEqual({ status: 200, count: 3 })

    // Use token3 for page 1 (fresh budget)
    const token3 = await seedToken(workspaceId, userId)

    // Page 1: limit=2 — composite cursor is "createdAt:id" for same-second stability
    const pageScope = fieldsInOrder([
      ['scope', scope],
      ['limit', '2'],
    ])
    const page1Res = await listMessages(pageScope, token3, slug)
    const page1 = await readNativeJson(page1Res, MessagePageResponse)
    expect({ status: page1Res.status, messages: page1.items.map((item) => item.body) }).toStrictEqual({
      status: 200,
      messages: ['message one', 'message two'],
    })
    const cursor = page1.nextCursor
    assert(Predicate.isString(cursor))

    // Page 2: cursor from page 1 (uses token2's remaining budget)
    const page2Res = await listMessages({ ...pageScope, cursor }, token2, slug)
    const page2 = await readNativeJson(page2Res, MessagePageResponse)
    expect({
      status: page2Res.status,
      messages: page2.items.map((item) => item.body),
    }).toStrictEqual({ status: 200, messages: ['message three'] })
    expect(page2.nextCursor).toBeNull()

    await verifyMcpPagination(fixture, scope)
  })
})
describe('message visibility', () => {
  // C2: workspace scope; messages visible via workspace scope; not returned under issue scope
  // 3 requests (post, list workspace scope, list issue scope) — within RATE_LIMIT_API_MAX=5
  test('c2: workspace-scoped post_message visible under workspace scope; not under issue scope', async () => {
    const { issueId, listMessages, postMessage, slug, userId, workspaceId } = await seedAgentMessagesFixture()
    const wsScope = 'workspace'
    const issueScope = `issue:${issueId}`

    const res = await postMessage({ scope: wsScope, body: 'workspace-wide notice' })
    const msg = await readNativeJson(res, Schema.Struct({ body: Schema.String, scope: Schema.String }))
    expect({ status: res.status, scope: msg.scope }).toStrictEqual({ status: 201, scope: wsScope })

    const token2 = await seedToken(workspaceId, userId)

    // Should appear in workspace channel
    const wsListRes = await listMessages({ scope: wsScope }, token2, slug)
    const wsBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ body: Schema.String, scope: Schema.String })).pipe(Schema.mutable),
    })
    const wsBody = await readNativeJson(wsListRes, wsBodyShape)
    expect({
      status: wsListRes.status,
      containsNotice: wsBody.items.some((item) => item.body === 'workspace-wide notice'),
    }).toStrictEqual({ status: 200, containsNotice: true })

    // Should NOT appear in issue channel
    const issueListRes = await listMessages({ scope: issueScope }, token2, slug)
    const issueBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ body: Schema.String })).pipe(Schema.mutable),
    })
    const issueBody = await readNativeJson(issueListRes, issueBodyShape)
    expect({
      status: issueListRes.status,
      containsNotice: issueBody.items.some((item) => item.body === 'workspace-wide notice'),
    }).toStrictEqual({ status: 200, containsNotice: false })
  })

  // C3: CAPSTONE — spans agents + file-claims + agent-messages
  // Uses multiple tokens to stay within rate limit (5 per token)
})
describe('coordinated file claims', () => {
  // PROJ-248: many sequential MCP round-trips; full-suite contention pushes this past the 5s default
  test('c3: capstone — two agents coordinate via messages; force-claim posts override notice', async () => {
    const fixture = await seedAgentMessagesFixture()
    const { mcpCall, projectId, token, userId, workspaceId } = fixture
    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Agent Issue' })
    const scope = `issue:${issue2.id}`

    const { agent1, agent2 } = await startContendedClaim(fixture, issue2.id, scope)
    // A fleet session belongs to its credential, not every token owned by this user.
    // Reset the fixture budget between phases without impersonating the fleet from a new token.
    await resetRateLimits()
    const token2 = token

    const readRes = await mcpCall('list_messages', { scope }, token2)
    const readBody = await readNativeJson(readRes, RpcTextResponse)
    const readData = parseNativeMcpText(readBody.result.content[0].text, MessageBodiesResponse)
    expect({
      status: readRes.status,
      hasReleaseRequest: readData.items.some((item) => item.body.includes('can you release?')),
    }).toStrictEqual({ status: 200, hasReleaseRequest: true })

    // Agent 1 releases path A
    const releaseRes = await mcpCall('release_files', { paths: ['src/coord.ts'], issueId: issue2.id }, token2)
    expect(releaseRes.status).toBe(200)

    // Agent 2 re-claims path A successfully
    const reclaimRes = await mcpCall(
      'claim_files',
      { issueId: issue2.id, agentId: agent2.id, paths: ['src/coord.ts'] },
      token2,
    )
    const reclaimBody = await readNativeJson(reclaimRes, RpcTextResponse)
    const reclaimData = parseNativeMcpText(reclaimBody.result.content[0].text, CreatedClaimsResponse)
    expect({ status: reclaimRes.status, issueId: reclaimData.created[0].issueId }).toStrictEqual({
      status: 200,
      issueId: issue2.id,
    })

    // Agent 1 claims path B so agent2 can force-steal it
    const claimBRes = await mcpCall(
      'claim_files',
      { issueId: issue2.id, agentId: agent1.id, paths: ['src/forced.ts'] },
      token2,
    )
    expect(claimBRes.status).toBe(200)

    await verifyForcedClaim(fixture, agent2)
  }, 15_000)
})
describe('workspace isolation', () => {
  // C4: workspace isolation; issue-scope isolation; cursor stability
  // 4 requests (post, list from other ws, post other-issue, list-ws scope) within limit
  test('c4: workspace isolation and issue-scope isolation', async () => {
    const { issueId, listMessages, postMessage, slug, userId, workspaceId } = await seedAgentMessagesFixture()
    const scope = `issue:${issueId}`

    // Post a message in workspace X
    await postMessage({ scope, body: 'workspace-X message' })

    // Workspace Y should not see workspace X's messages
    const other = await seedFixture({ role: 'owner' })
    const otherProject = await seedProject(other.workspace.id)
    const otherIssue = await seedIssue(other.workspace.id, otherProject.id, other.user.id, {
      title: 'Other',
    })
    const otherScope = `issue:${otherIssue.id}`

    // Post in workspace Y's issue scope
    const token2 = await seedToken(workspaceId, userId)
    const otherPostRes = await fetchNativeApi(
      'http://localhost/api/agent-messages',
      requestOptionsWithBody(
        'POST',
        authHeaders(other.token, other.workspace.slug),
        JSON.stringify({ body: 'workspace-Y message', scope: otherScope }),
      ),
    )
    expect(otherPostRes.status).toBe(201)

    // Workspace X cannot see workspace Y messages
    const xListRes = await listMessages({ scope }, token2, slug)
    const xBody = await readNativeJson(xListRes, MessageBodiesResponse)
    expect({
      status: xListRes.status,
      containsForeign: xBody.items.some((item) => item.body === 'workspace-Y message'),
      containsOwn: xBody.items.some((item) => item.body === 'workspace-X message'),
    }).toStrictEqual({ status: 200, containsForeign: false, containsOwn: true })

    // Issue-scope isolation: workspace-channel messages don't bleed into issue scope
    const wsScope = 'workspace'
    await postMessage({ scope: wsScope, body: 'ws-channel msg' }, token2, slug)

    const token3 = await seedToken(workspaceId, userId)
    const isoRes = await listMessages({ scope }, token3, slug)
    const isoBody = await readNativeJson(isoRes, MessageBodiesResponse)
    expect({
      status: isoRes.status,
      containsNotice: isoBody.items.some((item) => item.body === 'ws-channel msg'),
    }).toStrictEqual({ status: 200, containsNotice: false })
  })

  // --- Heartbeat refresh on a live agentId (PROJ-929) ---

  test("post_message refreshes a live agentId's heartbeat, but never revives a stale one", async () => {
    const { issueId, ownSession, postMessage, workspaceId } = await seedAgentMessagesFixture()
    const { agentSessionId: live } = await seedAgentLease(workspaceId, issueId)
    await ownSession(live)
    const backdated = currentEpochSeconds() - 10
    await env.DB.prepare('UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?').bind(backdated, live).run()

    const res = await postMessage({ scope: `issue:${issueId}`, agentId: live, body: 'still here' })
    expect(res.status).toBe(201)
    await expect(heartbeatOf(live)).resolves.toBeGreaterThan(backdated)

    const { agentSessionId: dead } = await seedAgentLease(workspaceId, issueId, { live: false })
    await ownSession(dead)
    const deadBefore = await heartbeatOf(dead)

    const res2 = await postMessage({
      scope: `issue:${issueId}`,
      agentId: dead,
      body: 'ghost post',
    })
    expect(res2.status).toBe(201)
    await expect(heartbeatOf(dead)).resolves.toBe(deadBefore)
  })
})
