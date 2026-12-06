import { Predicate, Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'
import { HTTP_BAD_REQUEST, HTTP_CONFLICT, HTTP_CREATED, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { runInOrder } from '#tests/run-effect.ts'

import {
  Agent,
  AgentListResponse,
  callMcpJson,
  ClaimFilesResponse,
  ErrorBody,
  FileClaimListResponse,
  hasItems,
  homeMcpCall,
  Issue,
  issueIdFor,
  LeaseListResponse,
  LeaseResponse,
  MessageListResponse,
  OkResponse,
  oneItem,
  PathSet,
  pathsForTarget,
  pathX,
  pathY,
  Principal,
  ReleaseFilesResponse,
  request,
  Scope,
  scopeStringFor,
  seed,
  SinglePath,
  StartWorkResponse,
  statusOutcome,
} from './helpers.ts'
import type { Fixture } from './helpers.ts'

const Action = Schema.Union([
  Schema.Struct({ name: Schema.Literal('reset'), params: Schema.Struct({}) }),
  Schema.Struct({
    name: Schema.Literals(['register', 'heartbeat', 'end']),
    params: Schema.Struct({ agent: Agent }),
  }),
  Schema.Struct({
    name: Schema.Literals(['claimIssue', 'releaseIssue']),
    params: Schema.Struct({ agent: Agent, issue: Issue }),
  }),
  Schema.Struct({
    name: Schema.Literal('claimFile'),
    params: Schema.Struct({ agent: Agent, target: PathSet }),
  }),
  Schema.Struct({
    name: Schema.Literal('releaseFile'),
    params: Schema.Struct({ path: SinglePath }),
  }),
  Schema.Struct({
    name: Schema.Literals(['postMessage', 'listMessages']),
    params: Schema.Struct({ caller: Principal, scope: Scope }),
  }),
])

const Row = Schema.Struct({ ordinal: Schema.Number, scenario: Schema.String, action: Action })

const applyRegister = async (fixture: Fixture, agent: typeof Agent.Type): Promise<string> => {
  const response = await request(fixture, '/api/agents', {
    method: 'POST',
    body: { name: agent, issueId: fixture.issue1Id },
  })
  if (response.status === HTTP_CREATED) {
    const { id } = await readNativeJson(response, IdResponse)
    fixture.agents[agent] = id
  }
  return statusOutcome(response.status)
}

const applyHeartbeat = async (fixture: Fixture, agent: typeof Agent.Type): Promise<string> => {
  const agentId = fixture.agents[agent]
  assert.isDefined(agentId)
  const response = await request(fixture, `/api/agents/${agentId}/heartbeat`, { method: 'POST' })
  return statusOutcome(response.status)
}

const applyEnd = async (fixture: Fixture, agent: typeof Agent.Type): Promise<string> => {
  const agentId = fixture.agents[agent]
  assert.isDefined(agentId)
  const response = await request(fixture, `/api/agents/${agentId}/end`, { method: 'POST' })
  if (response.status === HTTP_OK) {
    fixture.ended[agent] = true
  }
  return statusOutcome(response.status)
}

const applyClaimIssue = async (
  fixture: Fixture,
  agent: typeof Agent.Type,
  issue: typeof Issue.Type,
): Promise<string> => {
  const agentId = fixture.agents[agent]
  assert.isDefined(agentId)
  const response = await request(fixture, `/api/issues/${issueIdFor(fixture, issue)}/claim`, {
    method: 'POST',
    body: { agentId },
  })
  if (response.status === HTTP_CONFLICT) {
    const { error } = await readNativeJson(response, ErrorBody)
    return error?.includes('WIP limit reached') === true ? 'WipCap' : 'Conflict'
  }
  return statusOutcome(response.status)
}

const applyReleaseIssue = async (
  fixture: Fixture,
  agent: typeof Agent.Type,
  issue: typeof Issue.Type,
): Promise<string> => {
  const agentId = fixture.agents[agent]
  assert.isDefined(agentId)
  const response = await request(fixture, `/api/issues/${issueIdFor(fixture, issue)}/release`, {
    method: 'POST',
    body: { agentId },
  })
  return statusOutcome(response.status)
}

const applyClaimFile = async (
  fixture: Fixture,
  agent: typeof Agent.Type,
  target: typeof PathSet.Type,
): Promise<string> => {
  const agentId = fixture.agents[agent]
  assert.isDefined(agentId)
  const response = await request(fixture, '/api/file-claims', {
    method: 'POST',
    body: { issueId: fixture.issue1Id, agentId, paths: pathsForTarget(target) },
  })
  return statusOutcome(response.status)
}

const applyReleaseFile = async (fixture: Fixture, path: typeof SinglePath.Type): Promise<string> => {
  const paths = path === 'OnlyX' ? [pathX] : [pathY]
  const response = await request(fixture, '/api/file-claims/release', {
    method: 'POST',
    body: { paths },
  })
  return statusOutcome(response.status)
}

const applyMessage = async (
  fixture: Fixture,
  action: Extract<typeof Action.Type, { name: 'postMessage' | 'listMessages' }>,
): Promise<string> => {
  const scope = scopeStringFor(fixture, action.params.scope)
  if (action.name === 'postMessage') {
    const response = await request(fixture, '/api/agent-messages', {
      method: 'POST',
      caller: action.params.caller,
      body: { scope, body: `${action.params.caller}:${action.params.scope}` },
    })
    return statusOutcome(response.status)
  }
  const response = await request(fixture, `/api/agent-messages?scope=${encodeURIComponent(scope)}`, {
    caller: action.params.caller,
  })
  return statusOutcome(response.status)
}

const applyAction = async (fixture: Fixture, action: typeof Action.Type): Promise<string> => {
  switch (action.name) {
    case 'reset': {
      return 'Fixture'
    }
    case 'register': {
      return applyRegister(fixture, action.params.agent)
    }
    case 'heartbeat': {
      return applyHeartbeat(fixture, action.params.agent)
    }
    case 'end': {
      return applyEnd(fixture, action.params.agent)
    }
    case 'claimIssue': {
      return applyClaimIssue(fixture, action.params.agent, action.params.issue)
    }
    case 'releaseIssue': {
      return applyReleaseIssue(fixture, action.params.agent, action.params.issue)
    }
    case 'claimFile': {
      return applyClaimFile(fixture, action.params.agent, action.params.target)
    }
    case 'releaseFile': {
      return applyReleaseFile(fixture, action.params.path)
    }
    case 'postMessage':
    case 'listMessages': {
      return applyMessage(fixture, action)
    }
    default: {
      return assert.fail('Unhandled coordination action')
    }
  }
}

const holderFor = (fixture: Fixture, agentId: string | undefined): string => {
  if (Predicate.isNotNullish(agentId) && agentId === fixture.agents.AgentA) {
    return 'HeldByA'
  }
  if (Predicate.isNotNullish(agentId) && agentId === fixture.agents.AgentB) {
    return 'HeldByB'
  }
  return 'Nobody'
}

const sessionStateFor = (fixture: Fixture, agent: typeof Agent.Type, liveIds: ReadonlySet<string>): string => {
  const id = fixture.agents[agent]
  if (Predicate.isNullish(id)) {
    return 'Absent'
  }
  if (liveIds.has(id)) {
    return 'Live'
  }
  assert.isTrue(fixture.ended[agent])
  return 'Ended'
}

const observe = async (fixture: Fixture): Promise<Record<string, string | boolean>> => {
  const issueScope = encodeURIComponent(`issue:${fixture.issue1Id}`)
  const [agentsRes, leasesRes, claimsRes, wsRes, issueRes] = await Promise.all([
    request(fixture, '/api/agents'),
    request(fixture, '/api/issue-leases'),
    request(fixture, '/api/file-claims'),
    request(fixture, '/api/agent-messages?scope=workspace'),
    request(fixture, `/api/agent-messages?scope=${issueScope}`),
  ])
  const [agents, leases, claims, wsMessages, issueMessages] = await Promise.all([
    readNativeJson(agentsRes, AgentListResponse),
    readNativeJson(leasesRes, LeaseListResponse),
    readNativeJson(claimsRes, FileClaimListResponse),
    readNativeJson(wsRes, MessageListResponse),
    readNativeJson(issueRes, MessageListResponse),
  ])

  const liveIds = new Set(agents.items.filter((item) => item.live).map((item) => item.id))
  const lease1 = leases.items.find((item) => item.issueId === fixture.issue1Id)
  const lease2 = leases.items.find((item) => item.issueId === fixture.issue2Id)
  const claimX = claims.items.find((item) => item.path === pathX)
  const claimY = claims.items.find((item) => item.path === pathY)

  return {
    sessA: sessionStateFor(fixture, 'AgentA', liveIds),
    sessB: sessionStateFor(fixture, 'AgentB', liveIds),
    lease1: holderFor(fixture, lease1?.agentSessionId),
    lease2: holderFor(fixture, lease2?.agentSessionId),
    claimX: holderFor(fixture, claimX?.agentId),
    claimY: holderFor(fixture, claimY?.agentId),
    wsInbox: hasItems(wsMessages.items),
    issueInbox: hasItems(issueMessages.items),
  }
}

const capture = import.meta.glob<string>('./coordination-requests.tmp.ndjson', {
  eager: true,
  query: '?raw',
  import: 'default',
})
const trace = capture['./coordination-requests.tmp.ndjson']
  .trim()
  .split('\n')
  .map((line) => {
    const row: unknown = JSON.parse(line)
    assert(Schema.is(Row)(row))
    return row
  })

const withHighRateLimit = (onTestFinished: (callback: () => void) => void): void => {
  const limit = env.RATE_LIMIT_API_MAX
  env.RATE_LIMIT_API_MAX = '1000'
  onTestFinished(() => {
    env.RATE_LIMIT_API_MAX = limit
  })
}

describe('coordination conformance', () => {
  test.for([...new Set(trace.map((row) => row.scenario))])('%s', async (scenario, { onTestFinished }) => {
    expect.hasAssertions()
    withHighRateLimit(onTestFinished)
    const fixture = await seed()
    await runInOrder(
      trace.filter((step) => step.scenario === scenario),
      async (row) => {
        const observed = await applyAction(fixture, row.action)
        const actual = { ...(await observe(fixture)), outcome: observed }
        // oxlint-disable-next-line no-console -- Feed observations, never expected state, into the implementation-independent comparator.
        console.log(`PROJEKTOR_COORDINATION ${JSON.stringify({ ...row, actual })}`)
      },
    )
  })
})

describe('coordination lease and session parity', () => {
  test('agents, issue leases, and REST/MCP list parity', async ({ onTestFinished }) => {
    expect.hasAssertions()
    withHighRateLimit(onTestFinished)
    const fixture = await seed()
    const { issue1Id, issue2Id } = fixture

    const agentA = await callMcpJson(
      homeMcpCall(fixture, 'register_agent', { name: 'mcp-a', issueId: issue1Id }),
      IdResponse,
    )
    const agentB = await callMcpJson(
      homeMcpCall(fixture, 'register_agent', { name: 'mcp-b', issueId: issue2Id }),
      IdResponse,
    )
    const hb = await callMcpJson(homeMcpCall(fixture, 'heartbeat_agent', { id: agentA.id }), IdResponse)
    const mcpAgents = await callMcpJson(homeMcpCall(fixture, 'list_active_agents', {}), AgentListResponse)
    const lease = await callMcpJson(
      homeMcpCall(fixture, 'claim_issue', { issueId: issue1Id, agentId: agentA.id }),
      LeaseResponse,
    )
    expect({
      heartbeatId: hb.id,
      hasAgent: mcpAgents.items.some((item) => item.id === agentA.id),
      holder: lease.agentSessionId,
    }).toStrictEqual({
      heartbeatId: agentA.id,
      hasAgent: true,
      holder: agentA.id,
    })

    const mcpLeases = await callMcpJson(
      homeMcpCall(fixture, 'list_issue_leases', { issueId: issue1Id }),
      LeaseListResponse,
    )
    const restLeasesRes = await request(fixture, `/api/issues/${issue1Id}/leases`)
    expect(restLeasesRes.status).toBe(HTTP_OK)
    const restLeases = await readNativeJson(restLeasesRes, LeaseListResponse)
    expect(restLeases.items).toStrictEqual(mcpLeases.items)

    const released = await callMcpJson(
      homeMcpCall(fixture, 'release_issue', { issueId: issue1Id, agentId: agentA.id }),
      OkResponse,
    )
    expect(released.ok).toBe(true)
    await callMcpJson(homeMcpCall(fixture, 'end_agent', { id: agentB.id }), IdResponse)
  })

  test('lease conflict, WIP cap, and ended-agent negative controls', async ({ onTestFinished }) => {
    expect.hasAssertions()
    withHighRateLimit(onTestFinished)
    const fixture = await seed()
    const { issue1Id, issue2Id } = fixture

    const agentA = await callMcpJson(
      homeMcpCall(fixture, 'register_agent', { name: 'neg-a', issueId: issue1Id }),
      IdResponse,
    )
    const agentB = await callMcpJson(
      homeMcpCall(fixture, 'register_agent', { name: 'neg-b', issueId: issue2Id }),
      IdResponse,
    )
    await callMcpJson(homeMcpCall(fixture, 'claim_issue', { issueId: issue1Id, agentId: agentA.id }), LeaseResponse)

    const conflictRes = await request(fixture, `/api/issues/${issue1Id}/claim`, {
      method: 'POST',
      body: { agentId: agentB.id },
    })
    expect(conflictRes.status).toBe(HTTP_CONFLICT)
    const wipRes = await request(fixture, `/api/issues/${issue2Id}/claim`, {
      method: 'POST',
      body: { agentId: agentB.id },
    })
    expect(wipRes.status).toBe(HTTP_CONFLICT)

    await callMcpJson(homeMcpCall(fixture, 'end_agent', { id: agentA.id }), IdResponse)
    const endedClaim = await request(fixture, `/api/issues/${issue1Id}/claim`, {
      method: 'POST',
      body: { agentId: agentA.id },
    })
    expect(endedClaim.status).toBe(HTTP_BAD_REQUEST)
    const endedHb = await request(fixture, `/api/agents/${agentA.id}/heartbeat`, { method: 'POST' })
    expect(endedHb.status).toBe(HTTP_NOT_FOUND)
  })
})

describe('coordination file claims, inbox, and work-lifecycle parity', () => {
  test('file claims overlap rejection, force override, and release parity', async ({ onTestFinished }) => {
    expect.hasAssertions()
    withHighRateLimit(onTestFinished)
    const fixture = await seed()
    const { issue1Id, issue2Id } = fixture

    const agentA = await callMcpJson(
      homeMcpCall(fixture, 'register_agent', { name: 'fc-a', issueId: issue1Id }),
      IdResponse,
    )
    const agentB = await callMcpJson(
      homeMcpCall(fixture, 'register_agent', { name: 'fc-b', issueId: issue2Id }),
      IdResponse,
    )

    const claimed = await callMcpJson(
      homeMcpCall(fixture, 'claim_files', { issueId: issue1Id, agentId: agentA.id, paths: [pathX] }),
      ClaimFilesResponse,
    )
    expect(claimed.created.map((item) => item.path)).toStrictEqual([pathX])

    const overlap = await request(fixture, '/api/file-claims', {
      method: 'POST',
      body: { issueId: issue2Id, agentId: agentB.id, paths: [pathX, pathY] },
    })
    expect(overlap.status).toBe(HTTP_CONFLICT)
    const listedClaims = await callMcpJson(homeMcpCall(fixture, 'list_file_claims', {}), FileClaimListResponse)
    expect(listedClaims.items.map((item) => item.path)).toStrictEqual([pathX])

    const forced = await callMcpJson(
      homeMcpCall(fixture, 'claim_files', { issueId: issue2Id, agentId: agentB.id, paths: [pathX], force: true }),
      ClaimFilesResponse,
    )
    expect(forced.overridden.map((item) => item.path)).toStrictEqual([pathX])
    const released = await callMcpJson(homeMcpCall(fixture, 'release_files', { paths: [pathX] }), ReleaseFilesResponse)
    expect(released.count).toBe(oneItem)
  })

  test('scoped messaging pagination and cross-workspace isolation', async ({ onTestFinished }) => {
    expect.hasAssertions()
    withHighRateLimit(onTestFinished)
    const fixture = await seed()
    const { issue1Id } = fixture

    const agent = await callMcpJson(
      homeMcpCall(fixture, 'register_agent', { name: 'msg-a', issueId: issue1Id }),
      IdResponse,
    )
    await callMcpJson(
      homeMcpCall(fixture, 'post_message', { scope: 'workspace', agentId: agent.id, body: 'msg-1' }),
      IdResponse,
    )
    await callMcpJson(
      homeMcpCall(fixture, 'post_message', { scope: 'workspace', agentId: agent.id, body: 'msg-2' }),
      IdResponse,
    )
    const page1 = await callMcpJson(
      homeMcpCall(fixture, 'list_messages', { scope: 'workspace', limit: oneItem }),
      MessageListResponse,
    )
    assert.isDefined(page1.nextCursor)
    const page2 = await callMcpJson(
      homeMcpCall(fixture, 'list_messages', { scope: 'workspace', cursor: page1.nextCursor, limit: oneItem }),
      MessageListResponse,
    )
    expect(page2.items.map((item) => item.body)).toStrictEqual(['msg-2'])

    const awayDenied = await request(fixture, `/api/agent-messages?scope=${encodeURIComponent(`issue:${issue1Id}`)}`, {
      caller: 'Away',
    })
    expect(awayDenied.status).toBe(HTTP_NOT_FOUND)
    await callMcpJson(homeMcpCall(fixture, 'end_agent', { id: agent.id }), IdResponse)
  })
})

describe('coordination work-lifecycle parity', () => {
  test('start_work and finish_work parity across MCP and REST', async ({ onTestFinished }) => {
    expect.hasAssertions()
    withHighRateLimit(onTestFinished)
    const fixture = await seed()
    const { issue1Id, issue2Id } = fixture

    const mcpStarted = await callMcpJson(
      homeMcpCall(fixture, 'start_work', { name: 'mcp-worker', issue: issue1Id, paths: [pathY] }),
      StartWorkResponse,
    )
    expect(mcpStarted.lease.issueId).toBe(issue1Id)
    await callMcpJson(
      homeMcpCall(fixture, 'finish_work', { sessionId: mcpStarted.sessionId, issue: issue1Id }),
      IdResponse,
    )

    const restStartedRes = await request(fixture, '/api/agents/start-work', {
      method: 'POST',
      body: { name: 'rest-worker', issue: issue2Id, paths: [pathX] },
    })
    expect(restStartedRes.status).toBe(HTTP_CREATED)
    const restStarted = await readNativeJson(restStartedRes, StartWorkResponse)
    const restFinishedRes = await request(fixture, '/api/agents/finish-work', {
      method: 'POST',
      body: { sessionId: restStarted.sessionId, issue: issue2Id },
    })
    expect(restFinishedRes.status).toBe(HTTP_OK)
  })
})
