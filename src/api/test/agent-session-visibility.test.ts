import { beforeEach, describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { currentEpochSeconds } from '#contracts/time.ts'

import { registerAgent, listAgents, seedAgentContext } from './agent-session-api-fixture.ts'
import type { AgentApiTestContext } from './agent-session-api-fixture.ts'
import { env } from './fixture-api.ts'
import { authHeaders, seedGroupGrant, seedIssue, seedProject } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { IdListResponse, IdResponse, ItemsResponse, readNativeJson } from './response-json.ts'

/*
 * PROJ-932: list_active_agents defaults to live entries only; includeStale widens the
 * heartbeat check but never returns an ended session; projectId scopes to one project
 * (key or uuid) via the linked issue; every item carries `live`, and a linked item
 * carries issueRef.
 */
// SeedProject's default key
const projectKey = 'PROJ'

describe('active and ended sessions', () => {
  beforeEach<AgentApiTestContext>(seedAgentContext)

  test<AgentApiTestContext>('excludes a session with a stale heartbeat by default; includeStale:true includes it, flagged live:false', async ({
    projectFixture: { slug, token },
  }) => {
    const res = await registerAgent({ slug, token }, { name: 'stale-agent-932' })
    const session = await readNativeJson(res, IdResponse)
    const stale = currentEpochSeconds() - 200
    await env.DB.prepare('UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?').bind(stale, session.id).run()

    const withoutFlag = await listAgents({ slug, token })
    const withoutBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ id: Schema.String })).pipe(Schema.mutable),
    })
    const withoutBody = await readNativeJson(withoutFlag, withoutBodyShape)

    expect(withoutBody.items.some((selectedItem) => selectedItem.id === session.id)).toBe(false)

    const withFlag = await listAgents({ slug, token }, { includeStale: 'true' })
    const withBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ id: Schema.String, live: Schema.Boolean })).pipe(Schema.mutable),
    })
    const withBody = await readNativeJson(withFlag, withBodyShape)
    const item = withBody.items.find((selectedItem) => selectedItem.id === session.id)

    expect(item).toBeDefined()
    expect(item?.live).toBe(false)
  })

  /* The includeStale option widens the heartbeat check on an *active* session; it must never reach
   * into ended sessions, which end_agent explicitly moves out of the pool for good. */
  test<AgentApiTestContext>('never returns an ended session, with or without includeStale', async ({
    projectFixture: { slug, token },
  }) => {
    const res = await registerAgent({ slug, token }, { name: 'ended-agent-932' })
    const session = await readNativeJson(res, IdResponse)
    await fetchNativeApi(`http://localhost/api/agents/${session.id}/end`, {
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const withoutFlag = await listAgents({ slug, token })
    const withoutBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ id: Schema.String })).pipe(Schema.mutable),
    })
    const withoutBody = await readNativeJson(withoutFlag, withoutBodyShape)

    expect(withoutBody.items.some((item) => item.id === session.id)).toBe(false)

    const withFlag = await listAgents({ slug, token }, { includeStale: 'true' })
    const withBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ id: Schema.String })).pipe(Schema.mutable),
    })
    const withBody = await readNativeJson(withFlag, withBodyShape)

    expect(withBody.items.some((item) => item.id === session.id)).toBe(false)
  })

  test<AgentApiTestContext>('a fresh session is flagged live:true', async ({ projectFixture: { slug, token } }) => {
    const res = await registerAgent({ slug, token }, { name: 'fresh-agent-932' })
    const session = await readNativeJson(res, IdResponse)

    const listRes = await listAgents({ slug, token })
    const bodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ id: Schema.String, live: Schema.Boolean })).pipe(Schema.mutable),
    })
    const body = await readNativeJson(listRes, bodyShape)

    expect(body.items.find((item) => item.id === session.id)?.live).toBe(true)
  })
})

describe('session issue references and project access', () => {
  beforeEach<AgentApiTestContext>(seedAgentContext)

  test<AgentApiTestContext>('includes the issue reference only for a linked session', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Linked' })
    const linked = await registerAgent({ slug, token }, { name: 'linked-932', issueId: issue.id })
    const linkedSession = await readNativeJson(linked, IdResponse)
    const unlinked = await registerAgent({ slug, token }, { name: 'unlinked-932' })
    const unlinkedSession = await readNativeJson(unlinked, IdResponse)

    const res = await listAgents({ slug, token })
    const sessionRef = Schema.Struct({ id: Schema.String, issueRef: Schema.optionalKey(Schema.String) })
    const bodyShape = Schema.Struct({
      items: Schema.Array(sessionRef).pipe(Schema.mutable),
    })
    const body = await readNativeJson(res, bodyShape)
    const byId = new Map(body.items.map((item) => [item.id, item]))

    expect(byId.get(linkedSession.id)?.issueRef).toBe(`${projectKey}-${issue.number}`)
    expect(byId.get(unlinkedSession.id)).toBeDefined()
    expect(byId.get(unlinkedSession.id)).not.toHaveProperty('issueRef')
  })

  /*
   * The fixture project is the only one the fixture user (role: member) has a grant
   * on; a second project in the SAME workspace, also granted, proves the projectId
   * filter itself excludes the other project's sessions — not merely visibility.
   */
  test<AgentApiTestContext>("projectId filters to the granted project's sessions, excluding a second same-workspace project's (by key and uuid)", async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const otherProject = await seedProject(workspaceId, 'OTHR')
    await seedGroupGrant(workspaceId, userId, otherProject.id, 'member')

    const issueA = await seedIssue(workspaceId, projectId, userId, { title: 'In A' })
    const linkedA = await registerAgent({ slug, token }, { name: 'linked-a-932', issueId: issueA.id })
    const linkedASession = await readNativeJson(linkedA, IdResponse)

    const issueB = await seedIssue(workspaceId, otherProject.id, userId, { title: 'In B' })
    const linkedB = await registerAgent({ slug, token }, { name: 'linked-b-932', issueId: issueB.id })
    const linkedBSession = await readNativeJson(linkedB, IdResponse)

    const sessionListShape = Schema.Struct({ items: IdListResponse })
    const byKey = await listAgents({ slug, token }, { projectId: projectKey })
    const byKeyBody = await readNativeJson(byKey, sessionListShape)
    const byKeyIds = byKeyBody.items.map((item) => item.id)

    expect(byKeyIds).toContain(linkedASession.id)
    expect(byKeyIds).not.toContain(linkedBSession.id)

    const byUuid = await listAgents({ slug, token }, { projectId })
    const byUuidBody = await readNativeJson(byUuid, sessionListShape)
    const byUuidIds = byUuidBody.items.map((item) => item.id)

    expect(byUuidIds).toContain(linkedASession.id)
    expect(byUuidIds).not.toContain(linkedBSession.id)
  })

  test<AgentApiTestContext>("a member with no grant on a project gets an empty result for that project's key or uuid", async ({
    projectFixture: { slug, token, userId, workspaceId },
  }) => {
    const hidden = await seedProject(workspaceId, 'HIDN')
    // No seedGroupGrant for `userId` on `hidden` — it stays invisible to them.
    const issue = await seedIssue(workspaceId, hidden.id, userId, { title: 'Hidden' })
    await registerAgent({ slug, token }, { name: 'hidden-agent-932', issueId: issue.id })

    const byKey = await listAgents({ slug, token }, { projectId: 'HIDN' })
    const byKeyBody = await readNativeJson(byKey, ItemsResponse)

    expect(byKeyBody.items).toHaveLength(0)

    const byUuid = await listAgents({ slug, token }, { projectId: hidden.id })
    const byUuidBody = await readNativeJson(byUuid, ItemsResponse)

    expect(byUuidBody.items).toHaveLength(0)
  })
})
