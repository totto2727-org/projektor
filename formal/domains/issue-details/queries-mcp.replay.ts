import { Exit, Predicate, Schema, String } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import {
  authHeaders,
  seedGroupGrant,
  seedIssue,
  seedMember,
  seedProject,
  seedToken,
  seedUser,
  seedWorkspaceRoles,
} from '#api/test/helpers.ts'
import { nativeMcpRequest, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { IdResponse, OkResponse, parseNativeMcpText, readNativeJson } from '#api/test/response-json.ts'
import { resetRateLimitAndFetch as fetchNativeApi } from '#api/test/wiki-api-fixture.ts'
import { HTTP_CONFLICT, HTTP_CREATED, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { runInOrder } from '#tests/run-effect.ts'

const LeaseActor = Schema.Literals(['Owner', 'Member', 'Viewer', 'UngrantedMember', 'ForeignOwner'])
const LeaseAgent = Schema.Literals(['NoAgent', 'AgentA', 'AgentB'])
const SessionHealth = Schema.Literals(['Live', 'Stale'])
const LeaseIssueStatus = Schema.Literals(['Backlog', 'Todo', 'Done'])
const LeaseOutcome = Schema.Literals([
  'Init',
  'Claimed',
  'Released',
  'ProjectedVisible',
  'ProjectedEmpty',
  'Conflict',
  'Forbidden',
  'NotFound',
])

const LeaseAction = Schema.Union([
  Schema.Struct({
    name: Schema.Literals(['claim', 'release']),
    params: Schema.Struct({ actor: LeaseActor, agent: LeaseAgent }),
  }),
  Schema.Struct({ name: Schema.Literal('expireHeartbeat'), params: Schema.Struct({}) }),
  Schema.Struct({
    name: Schema.Literal('setIssueState'),
    params: Schema.Struct({ nextStatus: LeaseIssueStatus, ready: Schema.Boolean }),
  }),
  Schema.Struct({
    name: Schema.Literal('queryPrioritized'),
    params: Schema.Struct({ actor: LeaseActor, includeBacklog: Schema.Boolean, excludeClaimed: Schema.Boolean }),
  }),
  Schema.Struct({ name: Schema.Literal('queryBatchOrSearch'), params: Schema.Struct({ actor: LeaseActor }) }),
])
const LeaseExpect = Schema.Struct({
  issueStatus: LeaseIssueStatus,
  dorReady: Schema.Boolean,
  holder: LeaseAgent,
  holderHealth: SessionHealth,
  outcome: LeaseOutcome,
  lastActor: LeaseActor,
})
const LeaseStep = Schema.Struct({ action: LeaseAction, expect: LeaseExpect })
const LeaseTrace = Schema.Struct({
  spec: Schema.Literal('IssueQueriesLeases'),
  name: Schema.String,
  steps: Schema.Array(LeaseStep),
})

const CommentItemSchema = Schema.Struct({ id: Schema.String, body: Schema.String, author_id: Schema.String })
const CommentPageSchema = Schema.Struct({ items: Schema.Array(CommentItemSchema) })
const PrioritizedResponseSchema = Schema.Struct({ issues: Schema.Array(Schema.Struct({ id: Schema.String })) })
const BatchResponseSchema = Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String })) })
const SearchResponseSchema = Schema.Array(Schema.Struct({ id: Schema.String }))
const LeaseItemSchema = Schema.Struct({ id: Schema.String, issueId: Schema.String, agentSessionId: Schema.String })
const LeasePageSchema = Schema.Struct({ items: Schema.Array(LeaseItemSchema) })
const McpTextChunk = Schema.Struct({ text: Schema.String })
const McpResultSchema = Schema.Struct({ content: Schema.Array(McpTextChunk) })
const McpEnvelopeSchema = Schema.Struct({
  result: Schema.optional(McpResultSchema),
  error: Schema.optional(Schema.Struct({ message: Schema.String })),
})

const decodeLeaseTrace = Schema.decodeExit(Schema.fromJsonString(LeaseTrace))

const rawTraces = import.meta.glob<string>('./*.traces.tmp.ndjson', {
  eager: true,
  import: 'default',
  query: '?raw',
})

const loadLeaseTraces = (): (typeof LeaseTrace.Type)[] => {
  const raw = rawTraces['./queries-leases.traces.tmp.ndjson']
  assert(Predicate.isString(raw), 'Missing trace oracle queries-leases.traces.tmp.ndjson')
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => String.isNonEmpty(line))
    .map((line) => {
      const exit = decodeLeaseTrace(line)
      assert(Exit.isSuccess(exit), 'Invalid trace row in queries-leases.traces.tmp.ndjson')
      return exit.value
    })
}

const api = 'http://localhost/api'
const staleOffsetSeconds = 7200
const emptyCount = 0
const oneItem = 1

const issueStatusWire: Record<typeof LeaseIssueStatus.Type, string> = {
  Backlog: 'backlog',
  Todo: 'todo',
  Done: 'done',
}

const leaseHttpStatus: Record<typeof LeaseOutcome.Type, number> = {
  Init: HTTP_OK,
  Claimed: HTTP_CREATED,
  Released: HTTP_OK,
  ProjectedVisible: HTTP_OK,
  ProjectedEmpty: HTTP_OK,
  Conflict: HTTP_CONFLICT,
  Forbidden: HTTP_FORBIDDEN,
  NotFound: HTTP_NOT_FOUND,
}

type LeaseHeaders = Record<typeof LeaseActor.Type, ReturnType<typeof authHeaders>>
type ConcreteAgent = Exclude<typeof LeaseAgent.Type, 'NoAgent'>

interface LeaseFixture {
  agentIds: Record<ConcreteAgent, string>
  headers: LeaseHeaders
  issueId: string
}

const startAgent = async (headers: ReturnType<typeof authHeaders>, name: string): Promise<string> => {
  const opts = requestOptionsWithBody('POST', headers, JSON.stringify({ name }))
  const res = await fetchNativeApi(`${api}/agents`, opts)
  expect(res.status).toBe(HTTP_CREATED)
  const payload = await readNativeJson(res, IdResponse)
  return payload.id
}

const setupLeaseFixture = async (): Promise<LeaseFixture> => {
  const { workspace, owner, member, viewer } = await seedWorkspaceRoles()
  const foreign = await seedWorkspaceRoles()
  const ungranted = await seedUser(`ungranted-iql-${workspace.slug}@example.com`)
  await seedMember(workspace.id, ungranted.id, 'member')
  const project = await seedProject(workspace.id)
  await Promise.all([
    seedGroupGrant(workspace.id, member.user.id, project.id, 'member'),
    seedGroupGrant(workspace.id, viewer.user.id, project.id, 'viewer'),
  ])
  const issue = await seedIssue(workspace.id, project.id, owner.user.id, {
    title: 'UniqueSearchNeedle9472',
    status: 'todo',
  })
  await env.DB.prepare('INSERT INTO issues_fts (issue_id, workspace_id, title, body) VALUES (?, ?, ?, ?)')
    .bind(issue.id, workspace.id, 'UniqueSearchNeedle9472', 'Acceptance Criteria Scope')
    .run()
  const ungrantedToken = await seedToken(workspace.id, ungranted.id)
  const headers: LeaseHeaders = {
    Owner: authHeaders(owner.token, workspace.slug),
    Member: authHeaders(member.token, workspace.slug),
    Viewer: authHeaders(viewer.token, workspace.slug),
    UngrantedMember: authHeaders(ungrantedToken, workspace.slug),
    ForeignOwner: authHeaders(foreign.owner.token, foreign.workspace.slug),
  }
  const agentIds: Record<ConcreteAgent, string> = {
    AgentA: await startAgent(headers.Member, 'agent-a'),
    AgentB: await startAgent(headers.Owner, 'agent-b'),
  }
  return { agentIds, headers, issueId: issue.id }
}

const executeBatchAndSearch = async (
  ctx: LeaseFixture,
  actor: typeof LeaseActor.Type,
  expectedVisible: boolean,
): Promise<void> => {
  const actorHeaders = ctx.headers[actor]
  const batchRes = await fetchNativeApi(`${api}/issues/batch?ids=${encodeURIComponent(ctx.issueId)}`, {
    headers: actorHeaders,
  })
  expect(batchRes.status).toBe(HTTP_OK)
  const batchData = await readNativeJson(batchRes, BatchResponseSchema)
  expect(batchData.items.some((item) => item.id === ctx.issueId)).toBe(expectedVisible)

  const searchRes = await fetchNativeApi(`${api}/issues/search?q=UniqueSearchNeedle9472`, { headers: actorHeaders })
  expect(searchRes.status).toBe(HTTP_OK)
  const searchData = await readNativeJson(searchRes, SearchResponseSchema)
  expect(searchData.some((item) => item.id === ctx.issueId)).toBe(expectedVisible)
}

const executePrioritizedQuery = async (
  ctx: LeaseFixture,
  params: { actor: typeof LeaseActor.Type; includeBacklog: boolean; excludeClaimed: boolean },
  expectedVisible: boolean,
): Promise<void> => {
  const qs = new URLSearchParams({
    includeBacklog: params.includeBacklog ? 'true' : 'false',
    excludeClaimed: params.excludeClaimed ? 'true' : 'false',
    includeNotReady: 'true',
  })
  const res = await fetchNativeApi(`${api}/issues/prioritized?${qs}`, { headers: ctx.headers[params.actor] })
  expect(res.status).toBe(HTTP_OK)
  const data = await readNativeJson(res, PrioritizedResponseSchema)
  expect(data.issues.some((item) => item.id === ctx.issueId)).toBe(expectedVisible)
}

const executeClaimOrRelease = async (
  ctx: LeaseFixture,
  action: { name: 'claim' | 'release'; params: { actor: typeof LeaseActor.Type; agent: typeof LeaseAgent.Type } },
  expectedOutcome: typeof LeaseOutcome.Type,
): Promise<void> => {
  assert(action.params.agent !== 'NoAgent', 'lease action requires a concrete agent')
  const body = JSON.stringify({ agentId: ctx.agentIds[action.params.agent] })
  const opts = requestOptionsWithBody('POST', ctx.headers[action.params.actor], body)
  const res = await fetchNativeApi(`${api}/issues/${ctx.issueId}/${action.name}`, opts)
  expect(res.status).toBe(leaseHttpStatus[expectedOutcome])
}

const executeLeaseAction = async (ctx: LeaseFixture, step: typeof LeaseStep.Type): Promise<void> => {
  const { action, expect: expected } = step
  if (action.name === 'claim' || action.name === 'release') {
    await executeClaimOrRelease(ctx, action, expected.outcome)
    return
  }
  if (action.name === 'expireHeartbeat') {
    const staleEpoch = currentEpochSeconds() - staleOffsetSeconds
    await env.DB.prepare('UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?')
      .bind(staleEpoch, ctx.agentIds.AgentA)
      .run()
    return
  }
  if (action.name === 'setIssueState') {
    const payload =
      action.params.nextStatus === 'Done'
        ? {
            status: issueStatusWire[action.params.nextStatus],
            completionReport: {
              summary: 'Formal conformance close',
              verification: 'https://github.com/totto2727-org/projektor/pull/1',
            },
          }
        : { status: issueStatusWire[action.params.nextStatus] }
    const opts = requestOptionsWithBody('PATCH', ctx.headers.Owner, JSON.stringify(payload))
    const res = await fetchNativeApi(`${api}/issues/${ctx.issueId}`, opts)
    expect(res.status).toBe(HTTP_OK)
    return
  }
  if (action.name === 'queryPrioritized') {
    await executePrioritizedQuery(ctx, action.params, expected.outcome === 'ProjectedVisible')
    return
  }
  await executeBatchAndSearch(ctx, action.params.actor, expected.outcome === 'ProjectedVisible')
}

const assertPersistedLeases = async (ctx: LeaseFixture, expected: (typeof LeaseStep.Type)['expect']): Promise<void> => {
  const leasesRes = await fetchNativeApi(`${api}/issues/${ctx.issueId}/leases`, { headers: ctx.headers.Owner })
  expect(leasesRes.status).toBe(HTTP_OK)
  const leasePage = await readNativeJson(leasesRes, LeasePageSchema)
  const leases = leasePage.items
  if (expected.holder === 'NoAgent' || expected.holderHealth === 'Stale') {
    expect(leases).toHaveLength(emptyCount)
  } else {
    expect(leases).toHaveLength(oneItem)
    expect(leases[0]?.agentSessionId).toBe(ctx.agentIds[expected.holder])
  }
}

type McpCaller = (token: string, name: string, args: Record<string, unknown>) => Promise<typeof McpEnvelopeSchema.Type>

const mcpText = (envelope: typeof McpEnvelopeSchema.Type): string => {
  const text = envelope.result?.content[0]?.text
  assert(Predicate.isString(text), 'Expected MCP text content')
  return text
}

const assertMcpRejected = (envelope: typeof McpEnvelopeSchema.Type): void => {
  const hasError = Predicate.isNotNullish(envelope.error)
  const text = envelope.result?.content[0]?.text ?? ''
  expect(hasError || text.toLowerCase().includes('not found') || text.toLowerCase().includes('forbidden')).toBe(true)
}

interface McpContext {
  callTool: McpCaller
  issueId: string
  ownerToken: string
  sessionId: string
  ungrantedToken: string
}

const verifyMcpComments = async (ctx: McpContext): Promise<void> => {
  const addEnv = await ctx.callTool(ctx.ownerToken, 'add_comment', { issueId: ctx.issueId, body: 'MCP hello' })
  const added = parseNativeMcpText(mcpText(addEnv), IdResponse)
  const badAdd = await ctx.callTool(ctx.ungrantedToken, 'add_comment', { issueId: ctx.issueId, body: 'Should fail' })
  assertMcpRejected(badAdd)

  const listEnv = await ctx.callTool(ctx.ownerToken, 'list_comments', { issueId: ctx.issueId })
  const listed = parseNativeMcpText(mcpText(listEnv), CommentPageSchema).items
  expect(listed.map((row) => row.id)).toStrictEqual([added.id])

  const updEnv = await ctx.callTool(ctx.ownerToken, 'update_comment', {
    issueId: ctx.issueId,
    commentId: added.id,
    body: 'MCP edited',
  })
  expect(parseNativeMcpText(mcpText(updEnv), OkResponse).ok).toBe(true)

  const delEnv = await ctx.callTool(ctx.ownerToken, 'delete_comment', { issueId: ctx.issueId, commentId: added.id })
  expect(parseNativeMcpText(mcpText(delEnv), OkResponse).ok).toBe(true)
}

const verifyMcpLinksAndReview = async (ctx: McpContext): Promise<void> => {
  const linkEnv = await ctx.callTool(ctx.ownerToken, 'create_link_attachment', {
    kind: 'url',
    entityType: 'issue',
    entityId: ctx.issueId,
    url: 'https://example.test/mcp-artifact',
    label: 'MCP artifact',
  })
  const linkAtt = parseNativeMcpText(mcpText(linkEnv), IdResponse)
  const revEnv = await ctx.callTool(ctx.ownerToken, 'set_attachment_review_status', {
    issueId: ctx.issueId,
    attachmentId: linkAtt.id,
    action: { kind: 'set', status: 'in_review' },
  })
  expect(parseNativeMcpText(mcpText(revEnv), OkResponse).ok).toBe(true)

  const badRev = await ctx.callTool(ctx.ungrantedToken, 'set_attachment_review_status', {
    issueId: ctx.issueId,
    attachmentId: linkAtt.id,
    action: { kind: 'clear' },
  })
  assertMcpRejected(badRev)
}

const verifyMcpQueriesAndLeases = async (ctx: McpContext): Promise<void> => {
  const batchEnv = await ctx.callTool(ctx.ownerToken, 'get_issues', { ids: [ctx.issueId] })
  expect(parseNativeMcpText(mcpText(batchEnv), BatchResponseSchema).items.some((item) => item.id === ctx.issueId)).toBe(
    true,
  )
  const prioEnv = await ctx.callTool(ctx.ownerToken, 'get_prioritized_issues', { includeNotReady: true })
  expect(
    parseNativeMcpText(mcpText(prioEnv), PrioritizedResponseSchema).issues.some((item) => item.id === ctx.issueId),
  ).toBe(true)
  const searchEnv = await ctx.callTool(ctx.ownerToken, 'search_issues', { query: 'McpParityNeedle8831' })
  expect(
    parseNativeMcpText(mcpText(searchEnv), BatchResponseSchema).items.some((item) => item.id === ctx.issueId),
  ).toBe(true)
  const claimEnv = await ctx.callTool(ctx.ownerToken, 'claim_issue', { issueId: ctx.issueId, agentId: ctx.sessionId })
  expect(claimEnv.error).toBeUndefined()
  const listLeaseEnv = await ctx.callTool(ctx.ownerToken, 'list_issue_leases', { issueId: ctx.issueId })
  expect(parseNativeMcpText(mcpText(listLeaseEnv), LeasePageSchema).items).toHaveLength(oneItem)
  const relEnv = await ctx.callTool(ctx.ownerToken, 'release_issue', { issueId: ctx.issueId, agentId: ctx.sessionId })
  expect(parseNativeMcpText(mcpText(relEnv), OkResponse).ok).toBe(true)
}

describe('IssueQueriesLeases FSL conformance replay (3-Worker REST + D1)', () => {
  const traces = loadLeaseTraces()

  test.each(traces)('$name', async (trace) => {
    const ctx = await setupLeaseFixture()
    await runInOrder(trace.steps, async (step) => {
      await executeLeaseAction(ctx, step)
      await assertPersistedLeases(ctx, step.expect)
    })
  })
})

describe('issue-details MCP tool parity and negative controls (3-Worker MCP + D1)', () => {
  test('exercises all 12 MCP issue-details tools with cross-project negative controls', async () => {
    const { workspace, owner } = await seedWorkspaceRoles()
    const ungranted = await seedUser(`mcp-ungranted-${workspace.slug}@example.com`)
    await seedMember(workspace.id, ungranted.id, 'member')
    const ungrantedToken = await seedToken(workspace.id, ungranted.id)
    const project = await seedProject(workspace.id)
    const issue = await seedIssue(workspace.id, project.id, owner.user.id, {
      title: 'McpParityNeedle8831',
      status: 'todo',
    })
    await env.DB.prepare('INSERT INTO issues_fts (issue_id, workspace_id, title, body) VALUES (?, ?, ?, ?)')
      .bind(issue.id, workspace.id, 'McpParityNeedle8831', 'Verify MCP parity')
      .run()
    const sessionId = await startAgent(authHeaders(owner.token, workspace.slug), 'mcp-agent')
    const callTool: McpCaller = async (token, name, args) => {
      const headers = { ...authHeaders(token, workspace.slug), 'Content-Type': 'application/json' }
      const req = nativeMcpRequest('tools/call', { name, arguments: args }, headers)
      const res = await fetchNativeApi(`http://localhost/mcp/${workspace.id}`, req)
      expect(res.status).toBe(HTTP_OK)
      return readNativeJson(res, McpEnvelopeSchema)
    }
    const mcpCtx: McpContext = { callTool, issueId: issue.id, ownerToken: owner.token, sessionId, ungrantedToken }
    await verifyMcpComments(mcpCtx)
    await verifyMcpLinksAndReview(mcpCtx)
    await verifyMcpQueriesAndLeases(mcpCtx)
  })
})
