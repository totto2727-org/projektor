import { afterEach, describe, expect, test } from '@effect/vitest'
import { Effect, Iterable } from 'effect'
import type { Schema } from 'effect'

import { assertAgentSessionAccess } from '#commands/agent-identity.ts'
import { listMessages, postMessage } from '#commands/agent-messages.ts'
import { endAgent, finishWork, heartbeatAgent, listActiveAgents, registerAgent } from '#commands/agents.ts'
import { claimFiles, listFileClaims, releaseFiles } from '#commands/file-claims.ts'
import { claimIssue, releaseIssue } from '#commands/issue-leases.ts'
import { updateIssue } from '#commands/issues.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { coreReply } from '#core/contract.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { inMemoryKV, inMemoryR2 } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

const databases: ReturnType<typeof createTestDatabase>[] = []

const expectForbidden = async function expectForbidden(result: Promise<unknown>): Promise<void> {
  await expect(result).rejects.toMatchObject({ kind: 'forbidden' })
}

const fixture = async function fixture(): Promise<
  ReturnType<typeof createTestDatabase> & { ctx: ServiceCtx; issueId: string }
> {
  const database = createTestDatabase()
  databases.push(database)
  const issueId = await runTestEffect(fixtureUuid)
  database.sqlite.exec(`
    INSERT INTO users (id,email,name,created_at) VALUES ('u','u@example.test','User',1);
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('w','Workspace','workspace',1);
    INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w','u','member',1);
    INSERT INTO projects (id,workspace_id,name,key,created_at,updated_at) VALUES ('p','w','Project','PROJ',1,1);
    INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('g','w','Group',1);
    INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('g','u','u',1);
    INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('g','p','member');
  `)
  database.sqlite
    .prepare(`INSERT INTO issues
    (id,workspace_id,project_id,number,title,status,priority,created_by_id,created_at,updated_at)
    VALUES (?,'w','p',1,'Original','backlog','medium','u',1,1)`)
    .run(issueId)
  const ctx: ServiceCtx = {
    db: database.db,
    kv: inMemoryKV(),
    r2: inMemoryR2(),
    workspaceId: 'w',
    userId: 'u',
    role: 'member',
    auth: { kind: 'agent', method: 'oauth', credentialId: 'grant-a' },
  }
  return { ...database, ctx, issueId }
}

const expectUnchangedIssueClaims = (sqlite: ReturnType<typeof createTestDatabase>['sqlite'], issueId: string): void => {
  expect(sqlite.prepare('SELECT title FROM issues WHERE id = ?').get(issueId)).toMatchObject({
    title: 'Original',
  })
}

const verifyForeignCommands = async (other: ServiceCtx, sessionId: string, issueId: string): Promise<void> => {
  await expectForbidden(runTestEffect(heartbeatAgent(other, { id: sessionId })))
  await expectForbidden(runTestEffect(endAgent(other, { id: sessionId })))
  await expectForbidden(runTestEffect(claimIssue(other, { agentId: sessionId, issueId })))
  await expectForbidden(runTestEffect(claimFiles(other, { agentId: sessionId, issueId, paths: ['src/b.ts'] })))
  await expectForbidden(
    runTestEffect(postMessage(other, { agentId: sessionId, body: 'spoofed', scope: `issue:${issueId}` })),
  )
  await expectForbidden(runTestEffect(releaseIssue(other, { issueId })))
  await expectForbidden(runTestEffect(releaseFiles(other, { paths: ['src/a.ts'] })))
  await expectForbidden(runTestEffect(updateIssue(other, issueId, { agentSessionId: sessionId, title: 'Spoofed' })))
  await expectForbidden(
    runTestEffect(
      finishWork(other, {
        completionReport: { summary: 'Spoofed', verification: 'Not performed' },
        issue: issueId,
        sessionId,
      }),
    ),
  )
}

const closeDatabases = (): void => {
  Iterable.forEach(databases.splice(0), (database) => {
    database.close()
  })
}

describe('agent session ownership at shared command boundaries', () => {
  afterEach(closeDatabases)

  test('denies foreign admin act-as but permits explicit administrative cleanup', async () => {
    expect.hasAssertions()

    const testFixture = await fixture()
    const session = await runTestEffect(
      registerAgent(testFixture.ctx, { issueId: testFixture.issueId, name: 'holder' }),
    )
    await runTestEffect(claimIssue(testFixture.ctx, { agentId: session.id, issueId: testFixture.issueId }))
    await runTestEffect(
      claimFiles(testFixture.ctx, { agentId: session.id, issueId: testFixture.issueId, paths: ['src/admin.ts'] }),
    )
    const admin: ServiceCtx = {
      ...testFixture.ctx,
      role: 'admin',
      auth: { kind: 'agent', method: 'oauth', credentialId: 'foreign-admin' },
    }

    await expect(
      runTestEffect(heartbeatAgent(admin, { allowAdministrativeOverride: true, id: session.id })),
    ).rejects.toMatchObject({
      kind: 'validation',
    })

    await expectForbidden(runTestEffect(heartbeatAgent(admin, { id: session.id })))
    await expectForbidden(
      runTestEffect(postMessage(admin, { agentId: session.id, body: 'spoofed', scope: 'workspace' })),
    )
    await expectForbidden(runTestEffect(claimIssue(admin, { agentId: session.id, issueId: testFixture.issueId })))
    await expectForbidden(
      runTestEffect(
        claimFiles(admin, {
          agentId: session.id,
          force: true,
          issueId: testFixture.issueId,
          paths: ['src/foreign.ts'],
        }),
      ),
    )
    await expectForbidden(
      runTestEffect(updateIssue(admin, testFixture.issueId, { agentSessionId: session.id, title: 'Spoofed' })),
    )
    await expectForbidden(
      runTestEffect(finishWork(admin, { issue: testFixture.issueId, sessionId: session.id, status: 'done' })),
    )
    await runTestEffect(releaseIssue(admin, { issueId: testFixture.issueId }))

    await expect(runTestEffect(releaseFiles(admin, { paths: ['src/admin.ts'] }))).resolves.toMatchObject({ count: 1 })
    await expect(runTestEffect(endAgent(admin, { id: session.id }))).resolves.toMatchObject({ status: 'ended' })

    expectUnchangedIssueClaims(testFixture.sqlite, testFixture.issueId)
  })
})

describe('agent session ownership at shared command boundaries (continued)', () => {
  afterEach(closeDatabases)

  test('uses a legacy token owner only when no newer credential owner exists', async () => {
    const testFixture = await fixture()
    testFixture.sqlite.exec(`INSERT INTO api_tokens (id,workspace_id,user_id,name,token_hash,scopes,created_at)
      VALUES ('token-a','w','u','Token','hash','["*"]',1)`)
    testFixture.ctx.auth = { kind: 'agent', method: 'pat', credentialId: 'token-a' }
    const session = await runTestEffect(registerAgent(testFixture.ctx, { name: 'legacy' }))
    testFixture.sqlite.prepare('UPDATE agent_sessions SET credential_id = NULL WHERE id = ?').run(session.id)

    // oxlint-disable-next-line rules/no-empty-object -- Heartbeat requires a JSON object while this case exercises omission of the agent id.
    await expect(runTestEffect(heartbeatAgent(testFixture.ctx, {}))).resolves.toMatchObject({ id: session.id })

    testFixture.sqlite
      .prepare("UPDATE agent_sessions SET credential_id = 'different-owner' WHERE id = ?")
      .run(session.id)
    await expectForbidden(runTestEffect(heartbeatAgent(testFixture.ctx, { id: session.id })))
  })

  test('rejects explicit cross-credential impersonation and release omissions before any mutation', async () => {
    expect.hasAssertions()

    const testFixture = await fixture()
    const session = await runTestEffect(
      registerAgent(testFixture.ctx, { issueId: testFixture.issueId, name: 'holder' }),
    )
    await runTestEffect(claimIssue(testFixture.ctx, { agentId: session.id, issueId: testFixture.issueId }))
    await runTestEffect(
      claimFiles(testFixture.ctx, { agentId: session.id, issueId: testFixture.issueId, paths: ['src/a.ts'] }),
    )
    testFixture.sqlite
      .prepare('UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?')
      .run(currentEpochSeconds() - 10, session.id)
    const before = testFixture.sqlite.prepare('SELECT * FROM agent_sessions WHERE id = ?').get(session.id)
    const other: ServiceCtx = { ...testFixture.ctx, auth: { kind: 'agent', method: 'oauth', credentialId: 'grant-b' } }
    await verifyForeignCommands(other, session.id, testFixture.issueId)

    expect(testFixture.sqlite.prepare('SELECT * FROM agent_sessions WHERE id = ?').get(session.id)).toStrictEqual(
      before,
    )
    expect(testFixture.sqlite.prepare('SELECT title FROM issues WHERE id = ?').get(testFixture.issueId)).toMatchObject({
      title: 'Original',
    })
    expect(
      testFixture.sqlite.prepare('SELECT released_at FROM issue_leases WHERE issue_id = ?').get(testFixture.issueId),
    ).toMatchObject({
      // oxlint-disable-next-line unicorn/no-null -- An active lease has a SQL NULL release timestamp.
      released_at: null,
    })
    expect(
      testFixture.sqlite
        .prepare('SELECT released_at FROM issue_file_claims WHERE issue_id = ?')
        .get(testFixture.issueId),
      // oxlint-disable-next-line unicorn/no-null -- A rejected command must leave the file claim’s release timestamp SQL NULL.
    ).toMatchObject({ released_at: null })
  })
})

describe('current grants and legacy session ownership', () => {
  afterEach(closeDatabases)

  test('preserves shared-credential fleet operations but applies current project grants', async () => {
    const testFixture = await fixture()
    testFixture.ctx.role = 'admin'
    const first = await runTestEffect(registerAgent(testFixture.ctx, { issueId: testFixture.issueId, name: 'one' }))
    const second = await runTestEffect(registerAgent(testFixture.ctx, { issueId: testFixture.issueId, name: 'two' }))

    await expect(runTestEffect(heartbeatAgent(testFixture.ctx, { id: first.id }))).resolves.toMatchObject({
      id: first.id,
    })
    await expect(runTestEffect(heartbeatAgent(testFixture.ctx, { id: second.id }))).resolves.toMatchObject({
      id: second.id,
    })

    testFixture.ctx.role = 'member'
    testFixture.sqlite.exec("DELETE FROM group_project_grants WHERE project_id = 'p'")

    await expect(runTestEffect(heartbeatAgent(testFixture.ctx, { id: first.id }))).rejects.toMatchObject({
      kind: 'not_found',
    })
    await expect(runTestEffect(endAgent(testFixture.ctx, { id: second.id }))).rejects.toMatchObject({
      kind: 'not_found',
    })
  })

  test('records new human ownership without inferring ownership of legacy null sessions', async () => {
    const testFixture = await fixture()
    testFixture.ctx.auth = { kind: 'human', method: 'access' }
    const session = await runTestEffect(registerAgent(testFixture.ctx, { name: 'browser' }))

    expect(
      testFixture.sqlite.prepare('SELECT credential_id,token_id FROM agent_sessions WHERE id = ?').get(session.id),
      // oxlint-disable-next-line unicorn/no-null -- A human-owned session stores its credential with a SQL NULL token ID.
    ).toMatchObject({ credential_id: 'user:u', token_id: null })
    // oxlint-disable-next-line rules/no-empty-object -- Heartbeat requires a JSON object while this case exercises omission of the agent id.
    await expect(runTestEffect(heartbeatAgent(testFixture.ctx, {}))).resolves.toMatchObject({ id: session.id })

    testFixture.sqlite.prepare('UPDATE agent_sessions SET credential_id = NULL WHERE id = ?').run(session.id)
    await expectForbidden(runTestEffect(heartbeatAgent(testFixture.ctx, { id: session.id })))
    testFixture.ctx.role = 'admin'
    await expectForbidden(runTestEffect(heartbeatAgent(testFixture.ctx, { id: session.id })))

    await expect(runTestEffect(endAgent(testFixture.ctx, { id: session.id }))).resolves.toMatchObject({
      status: 'ended',
    })
    await expect(
      runTestEffect(assertAgentSessionAccess({ ...testFixture.ctx, workspaceId: 'another' }, session.id)),
    ).rejects.toMatchObject({
      kind: 'not_found',
    })
  })
})

const wireSuccess = async function wireSuccess<S extends Schema.Codec<unknown>>(
  schema: S,
  value: S['Type'],
): Promise<string> {
  const wire = await runTestEffect(coreReply('coordination test', schema, Effect.succeed(value)))

  expect(wire).toContain('"_tag":"Success"')
  expect(wire).not.toContain(':null')

  return wire
}

describe('coordination reply omission', () => {
  afterEach(closeDatabases)

  test('omits missing session and lease fields and includes a real end timestamp', async () => {
    const { ctx, issueId } = await fixture()
    const live = await runTestEffect(registerAgent(ctx, { name: 'unlinked' }))
    const sessionWire = await wireSuccess(ApiResults.apiRegisterAgent, live)

    expect(sessionWire).not.toMatch(/"(?:issueId|tokenId|endedAt)":/u)

    const active = await runTestEffect(listActiveAgents(ctx, { includeStale: false }))
    const activeWire = await wireSuccess(ApiResults.apiListActiveAgents, active)

    expect(activeWire).not.toContain('"issueRef":')

    const lease = await runTestEffect(claimIssue(ctx, { issueId, agentId: live.id }))
    const leaseWire = await wireSuccess(ApiResults.apiClaimIssue, lease)

    expect(leaseWire).not.toMatch(/"(?:releasedAt|releaseReason)":/u)

    const ended = await runTestEffect(endAgent(ctx, { id: live.id }))

    expect(ended.endedAt).toBeGreaterThan(0)
    await expect(wireSuccess(ApiResults.apiEndAgent, ended)).resolves.toContain(`"endedAt":${String(ended.endedAt)}`)
  })

  test('omits holder and paging keys unless they have values', async () => {
    const { ctx, issueId } = await fixture()
    const scope = `issue:${issueId}`
    const message = await runTestEffect(postMessage(ctx, { scope, body: 'message' }))

    await expect(wireSuccess(ApiResults.apiPostMessage, message)).resolves.not.toContain('"agentId":')

    const page = await runTestEffect(listMessages(ctx, { scope, limit: 1 }))

    expect(page.items).toHaveLength(1)
    await expect(wireSuccess(ApiResults.apiListMessages, page)).resolves.not.toMatch(/"(?:agentId|nextCursor)":/u)
  })

  test('only released files have release data in their replies', async () => {
    const { ctx, issueId } = await fixture()
    const path = 'src/agentless.ts'
    const created = await runTestEffect(claimFiles(ctx, { issueId, paths: [path] }))
    const createdWire = await wireSuccess(ApiResults.apiClaimFiles, created)
    const listed = await runTestEffect(listFileClaims(ctx, { issueId }))
    const listedWire = await wireSuccess(ApiResults.apiListFileClaims, listed)
    const activeWire = [createdWire, listedWire]

    expect(activeWire.every((wire) => wire.includes(`"path":"${path}"`))).toBe(true)
    expect(activeWire.some((wire) => /"(?:agentId|releasedAt)":/u.test(wire))).toBe(false)

    const released = await runTestEffect(releaseFiles(ctx, { paths: [path] }))

    expect(released.released[0]).toMatchObject({ path, releaseReason: 'released' })

    const releasedWire = await wireSuccess(ApiResults.apiReleaseFiles, released)

    expect(releasedWire).toContain('"releasedAt":')
    expect(releasedWire).not.toContain('"agentId":')
  })
})
