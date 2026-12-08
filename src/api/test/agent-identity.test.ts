import { afterAll, assert, beforeAll, beforeEach, describe, expect, test } from '@effect/vitest'
import { Predicate } from 'effect'

/*
 * PROJ-894: stateless agent identity. register_agent records the credential that made the
 * call; claim_issue / heartbeat_agent / end_agent may then omit the agent id when that
 * credential owns exactly one (live) session, and must pass it otherwise.
 */
import { currentEpochSeconds } from '#contracts/time.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { hashToken, seedIssue, seedProjectFixture, seedToken } from './helpers.ts'
import { fetchNativeMcpTool } from './native-fetch.ts'
import { JsonRecordResponse, McpRpcResponse, parseNativeMcpText, readNativeJson } from './response-json.ts'

interface AgentIdentityTestContext {
  projectFixture: Awaited<ReturnType<typeof seedProjectFixture>>
}

interface AgentToolReceiver {
  bearer: string
  workspaceId: string
}

type AgentToolResult = { ok: true; value: Record<string, unknown> } | { ok: false; message: string }

const call = async function call(
  { bearer, workspaceId }: AgentToolReceiver,
  name: string,
  args?: Record<string, unknown>,
): Promise<AgentToolResult> {
  const res = await fetchNativeMcpTool(
    workspaceId,
    { arguments: args, name },
    { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
  )
  const body = await readNativeJson(res, McpRpcResponse)
  /*
   * A failure is either a JSON-RPC error or (PROJ-893) an isError tool result;
   * this suite is about identity resolution, not the error envelope.
   */
  if (body.error) {
    return { ok: false, message: body.error.message }
  }
  const text = body.result?.content?.[0]?.text
  assert(Predicate.isString(text))
  if (body.result?.isError === true) {
    return { ok: false, message: text }
  }
  return { ok: true, value: parseNativeMcpText(text, JsonRecordResponse) }
}

const credentialIdOf = async function credentialIdOf(bearer: string): Promise<string> {
  const row = await env.DB.prepare('SELECT id FROM api_tokens WHERE token_hash = ?')
    .bind(await hashToken(bearer))
    .first<{ id: string }>()
  assert.isNotNull(row, 'token row missing')
  return row.id
}

const register = async function register(workspaceId: string, bearer: string, name = 'agent'): Promise<string> {
  const rpcResult = await call({ bearer, workspaceId }, 'register_agent', { name })
  assert(rpcResult.ok)
  const { id } = rpcResult.value
  assert(Predicate.isString(id))
  return id
}

// These tests make more calls per token than vite.config.ts's RATE_LIMIT_API_MAX.
const prevApiMax = env.RATE_LIMIT_API_MAX
const raiseApiLimit = (): void => {
  env.RATE_LIMIT_API_MAX = '1000'
}
const restoreApiLimit = (): void => {
  env.RATE_LIMIT_API_MAX = prevApiMax
}
const seedAgentIdentity = async (context: AgentIdentityTestContext): Promise<void> => {
  context.projectFixture = await seedProjectFixture()
}

describe('covers PROJ-894: stateless agent identity', () => {
  beforeAll(raiseApiLimit)

  beforeEach<AgentIdentityTestContext>(seedAgentIdentity)

  afterAll(restoreApiLimit)

  test<AgentIdentityTestContext>('register_agent records the credential and auth method on the session', async ({
    projectFixture: { token, workspaceId },
  }) => {
    const id = await register(workspaceId, token)
    const row = await env.DB.prepare('SELECT auth_method, credential_id, token_id FROM agent_sessions WHERE id = ?')
      .bind(id)
      .first<{ auth_method: string; credential_id: string; token_id: string }>()
    const credentialId = await credentialIdOf(token)

    // The seedToken helper mints a `tok_` token, which the auth middleware classifies as a PAT.
    expect(row).toStrictEqual({
      auth_method: 'pat',
      credential_id: credentialId,
      token_id: credentialId,
    })
  })

  test<AgentIdentityTestContext>('one live session: claim_issue, heartbeat_agent and end_agent work without an agent id', async ({
    projectFixture: { projectId, token, userId, workspaceId },
  }) => {
    const sessionId = await register(workspaceId, token)
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Claim me' })

    const claim = await call({ bearer: token, workspaceId }, 'claim_issue', { issueId: issue.id })

    expect(claim).toMatchObject({ ok: true, value: { agentSessionId: sessionId } })

    const beat = await call({ bearer: token, workspaceId }, 'heartbeat_agent')

    expect(beat).toMatchObject({ ok: true, value: { id: sessionId } })

    const end = await call({ bearer: token, workspaceId }, 'end_agent')

    expect(end).toMatchObject({ ok: true, value: { status: 'ended' } })
  })

  test<AgentIdentityTestContext>('two sessions on a shared token: an omitted id is rejected with a hint, an explicit id works', async ({
    projectFixture: { projectId, token, userId, workspaceId },
  }) => {
    expect.hasAssertions()

    const firstAgent = await register(workspaceId, token, 'agent-a')
    await register(workspaceId, token, 'agent-b')
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Contended' })

    await runInOrder(
      [
        ['claim_issue', 'agentId', { issueId: issue.id }],
        ['heartbeat_agent', 'id', undefined],
        ['end_agent', 'id', undefined],
      ] as const,
      async ([tool, idField, args]): Promise<void> => {
        const rpcResult = await call({ bearer: token, workspaceId }, tool, args)
        assert(!rpcResult.ok)

        expect(rpcResult.message).toContain(`Pass ${idField} from register_agent`)
      },
    )

    const claim = await call({ bearer: token, workspaceId }, 'claim_issue', { issueId: issue.id, agentId: firstAgent })

    expect(claim).toMatchObject({ ok: true, value: { agentSessionId: firstAgent } })
  })

  test<AgentIdentityTestContext>('no session on the credential: an omitted id is rejected, even if another credential has one', async ({
    projectFixture: { projectId, token, userId, workspaceId },
  }) => {
    await register(workspaceId, token, 'owner-of-a-session')
    const other = await seedToken(workspaceId, userId)
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Not yours' })

    const rpcResult = await call({ bearer: other, workspaceId }, 'claim_issue', { issueId: issue.id })
    assert(!rpcResult.ok)

    expect(rpcResult.message).toContain('Pass agentId from register_agent')

    // A different credential's session is never picked up by mistake.
    const beat = await call({ bearer: other, workspaceId }, 'heartbeat_agent')

    expect(beat.ok).toBe(false)
  })
})

describe('agent identity after session lifecycle changes', () => {
  beforeAll(raiseApiLimit)

  beforeEach<AgentIdentityTestContext>(seedAgentIdentity)

  afterAll(restoreApiLimit)

  test<AgentIdentityTestContext>('an ended session no longer counts, so a fresh register_agent becomes the single session again', async ({
    projectFixture: { token, workspaceId },
  }) => {
    const first = await register(workspaceId, token, 'first')
    const result = await call({ bearer: token, workspaceId }, 'end_agent')

    expect(result.ok).toBe(true)

    const second = await register(workspaceId, token, 'second')

    const beat = await call({ bearer: token, workspaceId }, 'heartbeat_agent')

    expect(beat).toMatchObject({ ok: true, value: { id: second } })
    expect(second).not.toBe(first)
  })

  test<AgentIdentityTestContext>('a stale session can be revived by an id-less heartbeat, but cannot claim until then', async ({
    projectFixture: { projectId, token, userId, workspaceId },
  }) => {
    const sessionId = await register(workspaceId, token)
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Stale claim' })
    await env.DB.prepare('UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?')
      .bind(currentEpochSeconds() - 600, sessionId)
      .run()

    const claim = await call({ bearer: token, workspaceId }, 'claim_issue', { issueId: issue.id })

    expect(claim.ok).toBe(false)

    const beat = await call({ bearer: token, workspaceId }, 'heartbeat_agent')

    expect(beat).toMatchObject({ ok: true, value: { id: sessionId } })

    const resolvedValue = await call({ bearer: token, workspaceId }, 'claim_issue', { issueId: issue.id })

    expect(resolvedValue.ok).toBe(true)
  })

  test<AgentIdentityTestContext>('an explicit id still works exactly as before', async ({
    projectFixture: { token, workspaceId },
  }) => {
    const sessionId = await register(workspaceId, token)
    const beat = await call({ bearer: token, workspaceId }, 'heartbeat_agent', { id: sessionId })

    expect(beat).toMatchObject({ ok: true, value: { id: sessionId } })
  })

  test<AgentIdentityTestContext>('heartbeat_agent and end_agent reject the removed session id alias', async ({
    projectFixture: { token, workspaceId },
  }) => {
    const sessionId = await register(workspaceId, token)
    const beat = await call({ bearer: token, workspaceId }, 'heartbeat_agent', { agentId: sessionId })

    expect(beat.ok).toBe(false)

    const end = await call({ bearer: token, workspaceId }, 'end_agent', { agentId: sessionId })

    expect(end.ok).toBe(false)

    const explicitEnd = await call({ bearer: token, workspaceId }, 'end_agent', { id: sessionId })

    expect(explicitEnd).toMatchObject({ ok: true, value: { id: sessionId, status: 'ended' } })
  })

  test<AgentIdentityTestContext>("an abandoned stale session does not make a lone live agent's id-less heartbeat ambiguous", async ({
    projectFixture: { token, workspaceId },
  }) => {
    const abandoned = await register(workspaceId, token, 'crashed')
    await env.DB.prepare('UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?')
      .bind(currentEpochSeconds() - 3600, abandoned)
      .run()
    const live = await register(workspaceId, token, 'restarted')

    const beat = await call({ bearer: token, workspaceId }, 'heartbeat_agent')

    expect(beat).toMatchObject({ ok: true, value: { id: live } })
  })
})
