import { describe, expect, test } from '@effect/vitest'
import { Result, Schema } from 'effect'

import { env } from './fixture-api.ts'
import { authHeaders, seedIssueFixture, seedToken, toolError } from './helpers.ts'
import { fetchNativeApi, fetchNativeMcpTool, requestOptionsWithBody } from './native-fetch.ts'

const decodeSessionId = Schema.decodeUnknownResult(Schema.Struct({ id: Schema.String }))
const decodeReleasedClaimRows = Schema.decodeUnknownResult(
  Schema.Array(Schema.Struct({ path: Schema.String, released_at: Schema.Finite })),
)
const decodeEndedSession = Schema.decodeUnknownResult(Schema.Struct({ ended_at: Schema.Finite, status: Schema.String }))

const ownershipFixture = async function ownershipFixture(role: 'owner' | 'admin'): Promise<OwnershipFixture> {
  const testFixture = await seedIssueFixture({ role })
  const foreignToken = await seedToken(testFixture.workspaceId, testFixture.userId)
  const send = async (path: string, body: unknown, options?: SendOptions): Promise<Response> =>
    fetchNativeApi(
      `http://localhost${path}`,
      requestOptionsWithBody(
        options?.method ?? 'POST',
        authHeaders(options?.token ?? testFixture.token, testFixture.slug),
        JSON.stringify(body),
      ),
    )
  const registered = await send('/api/agents', { name: 'holder', issueId: testFixture.issueId })

  expect(registered.status).toBe(201)

  const session = Result.getOrThrow(decodeSessionId(await registered.json()))
  const result = await send(`/api/issues/${testFixture.issueId}/claim`, { agentId: session.id })

  expect(result.status).toBe(201)

  const resolvedValue = await send('/api/file-claims', {
    issueId: testFixture.issueId,
    agentId: session.id,
    paths: ['src/held.ts'],
  })

  expect(resolvedValue.status).toBe(201)

  return { ...testFixture, foreignToken, sessionId: session.id, send }
}

interface SendOptions {
  token?: string
  method?: string
}
type OwnershipFixture = Awaited<ReturnType<typeof seedIssueFixture>> & {
  foreignToken: string
  sessionId: string
  send: (path: string, body: unknown, options?: SendOptions) => Promise<Response>
}
type ActAs = 'heartbeat' | 'message' | 'issue claim' | 'file claim' | 'issue attribution' | 'finish work'

const actAs = function actAs(fixture: OwnershipFixture, action: string): Promise<Response> | undefined {
  const token = fixture.foreignToken
  switch (action) {
    case 'heartbeat': {
      return fixture.send(
        `/api/agents/${fixture.sessionId}/heartbeat`,
        { allowAdministrativeOverride: true },
        { token },
      )
    }
    case 'message': {
      return fixture.send(
        '/api/agent-messages',
        { scope: 'workspace', agentId: fixture.sessionId, body: 'Spoofed' },
        { token },
      )
    }
    case 'issue claim': {
      return fixture.send(`/api/issues/${fixture.issueId}/claim`, { agentId: fixture.sessionId }, { token })
    }
    case 'file claim': {
      return fixture.send(
        '/api/file-claims',
        { issueId: fixture.issueId, agentId: fixture.sessionId, paths: ['src/foreign.ts'], force: true },
        { token },
      )
    }
    case 'issue attribution': {
      return fixture.send(
        `/api/issues/${fixture.issueId}`,
        { title: 'Spoofed', agentSessionId: fixture.sessionId },
        { token, method: 'PATCH' },
      )
    }
    case 'finish work': {
      return fixture.send(
        '/api/agents/finish-work',
        { sessionId: fixture.sessionId, issue: fixture.issueId },
        { token },
      )
    }
    default: {
      return undefined
    }
  }
}

const coordinationState = async function coordinationState(fixture: OwnershipFixture): Promise<{
  session: Record<string, unknown> | null
  lease: Record<string, unknown> | null
  issue: Record<string, unknown> | null
  messages: Record<string, unknown>[]
  claims: Record<string, unknown>[]
}> {
  return {
    session: await env.DB.prepare('SELECT * FROM agent_sessions WHERE id = ?').bind(fixture.sessionId).first(),
    lease: await env.DB.prepare('SELECT * FROM issue_leases WHERE issue_id = ?').bind(fixture.issueId).first(),
    claims: await env.DB.prepare('SELECT * FROM issue_file_claims WHERE issue_id = ? ORDER BY path')
      .bind(fixture.issueId)
      .all()
      .then((result) => result.results),
    messages: await env.DB.prepare('SELECT * FROM agent_messages WHERE workspace_id = ? ORDER BY id')
      .bind(fixture.workspaceId)
      .all()
      .then((result) => result.results),
    issue: await env.DB.prepare('SELECT title, status FROM issues WHERE id = ?').bind(fixture.issueId).first(),
  }
}

describe.each(['owner', 'admin'] as const)('native Core session ownership for workspace %s', (role) => {
  test('ignores an unknown ownership action without changing coordination state', async () => {
    const fixture = await ownershipFixture(role)
    const before = await coordinationState(fixture)

    expect(actAs(fixture, 'future action')).toBeUndefined()
    await expect(coordinationState(fixture)).resolves.toStrictEqual(before)
  })

  test.each<ActAs>(['heartbeat', 'message', 'issue claim', 'file claim', 'issue attribution', 'finish work'])(
    'rejects foreign-credential %s without coordination side effects',
    async (action) => {
      const testFixture = await ownershipFixture(role)
      const before = await coordinationState(testFixture)
      const response = await actAs(testFixture, action)

      expect(response?.status).toBe(403)
      await expect(coordinationState(testFixture)).resolves.toStrictEqual(before)
    },
  )

  test('does not admit a caller-supplied override through MCP', async () => {
    const testFixture = await ownershipFixture(role)
    const before = await coordinationState(testFixture)
    const response = await fetchNativeMcpTool(
      testFixture.workspaceId,
      { name: 'heartbeat_agent', arguments: { id: testFixture.sessionId, allowAdministrativeOverride: true } },
      authHeaders(testFixture.foreignToken, testFixture.slug),
    )

    expect(response.status).toBe(200)
    expect(toolError(await response.json())).toMatchObject({ code: 'validation' })
    await expect(coordinationState(testFixture)).resolves.toStrictEqual(before)
  })

  test('allows foreign-credential administrative lease cleanup', async () => {
    const testFixture = await ownershipFixture(role)
    const response = await testFixture.send(`/api/issues/${testFixture.issueId}/release`, undefined, {
      token: testFixture.foreignToken,
    })

    expect(response.status).toBe(200)

    const result = await coordinationState(testFixture)

    expect(result.lease).toHaveProperty('released_at', expect.any(Number))
  })

  test('allows foreign-credential administrative files cleanup', async () => {
    const testFixture = await ownershipFixture(role)
    const response = await testFixture.send(
      '/api/file-claims/release',
      { paths: ['src/held.ts'] },
      { token: testFixture.foreignToken },
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ count: 1 })

    const result = await coordinationState(testFixture)

    expect(Result.getOrThrow(decodeReleasedClaimRows(result.claims)).map((claim) => claim.path)).toStrictEqual([
      'src/held.ts',
    ])
  })

  test('allows foreign-credential administrative session cleanup', async () => {
    const testFixture = await ownershipFixture(role)
    const response = await testFixture.send(`/api/agents/${testFixture.sessionId}/end`, undefined, {
      token: testFixture.foreignToken,
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ id: testFixture.sessionId, status: 'ended' })

    const state = await coordinationState(testFixture)
    const session = Result.getOrThrow(decodeEndedSession(state.session))

    expect(session.status).toBe('ended')
    expect(state.lease).toHaveProperty('released_at', expect.any(Number))
    expect(Result.getOrThrow(decodeReleasedClaimRows(state.claims)).map((claim) => claim.path)).toStrictEqual([
      'src/held.ts',
    ])
  })
})
