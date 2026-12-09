import { assert, beforeEach, describe, expect, test } from '@effect/vitest'
import { Predicate, Schema } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { registerAgent, seedAgentContext } from './agent-session-api-fixture.ts'
import type { AgentApiTestContext } from './agent-session-api-fixture.ts'
import { env } from './fixture-api.ts'
import { authHeaders, seedFixture, seedIssue } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { IdResponse, JsonRecordResponse, readNativeJson } from './response-json.ts'

describe('agent sessions', () => {
  beforeEach<AgentApiTestContext>(seedAgentContext)

  test<AgentApiTestContext>('a1: POST /api/agents registers a session and it appears in GET list filtered by issueId', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Test Issue' })

    const res = await registerAgent({ slug, token }, { name: 'test-agent', issueId: issue.id })

    expect(res.status).toBe(201)

    const session = await readNativeJson(res, Schema.Struct({ id: Schema.String, status: Schema.String }))

    expect(isNonEmptyText(session.id)).toBe(true)
    expect(session.status).toBe('active')

    const listRes = await fetchNativeApi(`http://localhost/api/agents?issueId=${issue.id}`, {
      headers: authHeaders(token, slug),
    })

    expect(listRes.status).toBe(200)

    const bodyShape = Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String })).pipe(Schema.mutable) })
    const body = await readNativeJson(listRes, bodyShape)

    expect(body.items.some((item) => item.id === session.id)).toBe(true)
  })

  // A2: heartbeat bumps last_heartbeat_at; stale session excluded from list
  test<AgentApiTestContext>('a2: heartbeat updates last_heartbeat_at; stale session is excluded from list', async ({
    projectFixture: { slug, token },
  }) => {
    const res = await registerAgent({ slug, token }, { name: 'heartbeat-agent' })

    expect(res.status).toBe(201)

    const session = await readNativeJson(res, IdResponse)

    // Heartbeat should succeed
    const hbRes = await fetchNativeApi(`http://localhost/api/agents/${session.id}/heartbeat`, {
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(hbRes.status).toBe(200)

    const updated = await readNativeJson(hbRes, Schema.Struct({ lastHeartbeatAt: Schema.Number }))

    expect(updated.lastHeartbeatAt).toSatisfy(Predicate.isNumber)

    // Backdate the heartbeat to simulate staleness (> 120s ago)
    const stale = currentEpochSeconds() - 200
    await env.DB.prepare('UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?').bind(stale, session.id).run()

    // Should now be excluded from active list
    const listRes = await fetchNativeApi('http://localhost/api/agents', {
      headers: authHeaders(token, slug),
    })

    expect(listRes.status).toBe(200)

    const listBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ id: Schema.String })).pipe(Schema.mutable),
    })
    const listBody = await readNativeJson(listRes, listBodyShape)

    expect(listBody.items.some((item) => item.id === session.id)).toBe(false)
  })
})

describe('agent sessions (continued)', () => {
  beforeEach<AgentApiTestContext>(seedAgentContext)

  // A3: end -> status='ended', excluded from active list
  test<AgentApiTestContext>('a3: POST /:id/end sets status=ended and excludes session from active list', async ({
    projectFixture: { slug, token },
  }) => {
    const res = await registerAgent({ slug, token }, { name: 'end-agent' })

    expect(res.status).toBe(201)

    const session = await readNativeJson(res, IdResponse)

    const endRes = await fetchNativeApi(`http://localhost/api/agents/${session.id}/end`, {
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(endRes.status).toBe(200)

    const ended = await readNativeJson(endRes, Schema.Struct({ endedAt: Schema.Number, status: Schema.String }))

    expect(ended.status).toBe('ended')
    expect(ended.endedAt).toBeGreaterThan(0)

    // Must not appear in active list
    const listRes = await fetchNativeApi('http://localhost/api/agents', {
      headers: authHeaders(token, slug),
    })
    const listBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ id: Schema.String })).pipe(Schema.mutable),
    })
    const listBody = await readNativeJson(listRes, listBodyShape)

    expect(listBody.items.some((item) => item.id === session.id)).toBe(false)
  })
})

describe('agent registration and isolation', () => {
  beforeEach<AgentApiTestContext>(seedAgentContext)

  test<AgentApiTestContext>('rejects a declared kind and omits missing fields from live sessions', async ({
    projectFixture: { slug, token },
  }) => {
    const agentRes = await registerAgent({ slug, token }, { name: 'bot' })

    expect(agentRes.status).toBe(201)

    const agentSession = await readNativeJson(agentRes, JsonRecordResponse)
    const missing = new Set(['kind', 'issueId', 'endedAt'])

    expect(Object.keys(agentSession).filter((field) => missing.has(field))).toStrictEqual([])

    const humanRes = await registerAgent({ slug, token }, { name: 'human-user', kind: 'human' })

    expect(humanRes.status).toBe(400)

    const listRes = await fetchNativeApi('http://localhost/api/agents', {
      headers: authHeaders(token, slug),
    })
    const listBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)).pipe(Schema.mutable),
    })
    const listBody = await readNativeJson(listRes, listBodyShape)
    const agent = listBody.items.find((item) => item.id === agentSession.id)
    assert(agent)

    expect(Object.keys(agent).filter((field) => missing.has(field))).toStrictEqual([])
    expect(listBody.items.some((item) => item.name === 'human-user')).toBe(false)
  })

  // A5: tenant isolation
  test<AgentApiTestContext>('a5: session in workspace X is not visible from workspace Y; heartbeat/end from Y -> 404', async ({
    projectFixture: { slug, token },
  }) => {
    const other = await seedFixture()

    // Register session in our workspace (X)
    const res = await registerAgent({ slug, token }, { name: 'isolated-agent' })
    const session = await readNativeJson(res, IdResponse)

    // Workspace Y should not see it
    const listRes = await fetchNativeApi('http://localhost/api/agents', {
      headers: authHeaders(other.token, other.workspace.slug),
    })
    const listBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ id: Schema.String })).pipe(Schema.mutable),
    })
    const listBody = await readNativeJson(listRes, listBodyShape)

    expect(listBody.items.some((item) => item.id === session.id)).toBe(false)

    // Heartbeat from Y -> 404
    const hbRes = await fetchNativeApi(`http://localhost/api/agents/${session.id}/heartbeat`, {
      headers: authHeaders(other.token, other.workspace.slug),
      method: 'POST',
    })

    expect(hbRes.status).toBe(404)

    // End from Y -> 404
    const endRes = await fetchNativeApi(`http://localhost/api/agents/${session.id}/end`, {
      headers: authHeaders(other.token, other.workspace.slug),
      method: 'POST',
    })

    expect(endRes.status).toBe(404)
  })
})

describe('session errors and listing', () => {
  beforeEach<AgentApiTestContext>(seedAgentContext)

  test<AgentApiTestContext>('handles POST /api/agents returns 400 for missing name', async ({
    projectFixture: { slug, token },
  }) => {
    // oxlint-disable-next-line rules/no-empty-object -- A valid JSON object lacking name must reach agent validation instead of failing JSON parsing.
    const res = await registerAgent({ slug, token }, {})

    expect(res.status).toBe(400)
  })

  test<AgentApiTestContext>('handles POST /api/agents returns 404 for unknown issueId', async ({
    projectFixture: { slug, token },
  }) => {
    const res = await registerAgent({ slug, token }, { name: 'orphan', issueId: await runTestEffect(fixtureUuid) })

    expect(res.status).toBe(404)
  })

  test<AgentApiTestContext>('handles POST /:id/heartbeat returns 404 for unknown id', async ({
    projectFixture: { slug, token },
  }) => {
    const res = await fetchNativeApi(`http://localhost/api/agents/${await runTestEffect(fixtureUuid)}/heartbeat`, {
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(404)
  })

  test<AgentApiTestContext>('handles POST /:id/end returns 404 for unknown id', async ({
    projectFixture: { slug, token },
  }) => {
    const res = await fetchNativeApi(`http://localhost/api/agents/${await runTestEffect(fixtureUuid)}/end`, {
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(404)
  })

  test<AgentApiTestContext>('handles GET /api/agents returns all active sessions in workspace', async ({
    projectFixture: { slug, token },
  }) => {
    await registerAgent({ slug, token }, { name: 'agent-1' })
    await registerAgent({ slug, token }, { name: 'agent-2' })

    const listRes = await fetchNativeApi('http://localhost/api/agents', {
      headers: authHeaders(token, slug),
    })
    const bodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ name: Schema.String })).pipe(Schema.mutable),
    })
    const body = await readNativeJson(listRes, bodyShape)
    const names = body.items.map((item) => item.name)

    expect(names).toContain('agent-1')
    expect(names).toContain('agent-2')
  })
})
