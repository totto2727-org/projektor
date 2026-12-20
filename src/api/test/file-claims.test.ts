import { beforeEach, describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { ApiResults } from '#contracts/api-results.ts'

import {
  setupClaimFixture,
  ClaimPathsResponse,
  claimFiles,
  releaseFiles,
  listFileClaims,
  mcpCall,
  listMessagesForScope,
  expectClaimNotice,
} from './file-claim-fixture.ts'
import type { FileClaimMcpAuth, FileClaimTestContext } from './file-claim-fixture.ts'
import { env } from './fixture-api.ts'
import { authHeaders, seedFixture, seedIssue, toolError } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import {
  parseNativeMcpText,
  ErrorMessageResponse,
  IdResponse,
  ItemsResponse,
  RpcTextResponse,
  readNativeJson,
} from './response-json.ts'

const hasHolderOrRelease = (claim: object): boolean =>
  'agentId' in claim || 'releasedAt' in claim || 'releaseReason' in claim

const expectListedThroughMcp = async function expectListedThroughMcp(
  auth: FileClaimMcpAuth,
  issueId: string,
): Promise<void> {
  // Verify via MCP — workspaceMiddleware requires X-Workspace-Slug
  const mcpRes = await mcpCall({ arguments: { issueId }, name: 'list_file_claims' }, auth)

  expect(mcpRes.status).toBe(200)

  const mcpBody = await readNativeJson(mcpRes, RpcTextResponse)
  const mcpData = parseNativeMcpText(mcpBody.result.content[0].text, ClaimPathsResponse)

  expect(mcpData.items.some((item) => item.path === 'src/foo.ts')).toBe(true)
}
const expectMcpConflict = async function expectMcpConflict(
  auth: FileClaimMcpAuth,
  issueId: string,
  contenderId: string,
): Promise<void> {
  // Verify via MCP — should also return a conflict tool error with holder info
  const mcpRes = await mcpCall(
    { arguments: { issueId: contenderId, paths: ['src/held.ts'] }, name: 'claim_files' },
    auth,
  )

  expect(mcpRes.status).toBe(200)

  const mcpBody = await readNativeJson(mcpRes, Schema.Struct({ error: Schema.optional(Schema.Unknown) }))

  expect(mcpBody.error).toBeUndefined()

  const conflict = toolError(mcpBody)

  expect({ code: conflict?.code, namesHolder: conflict?.message.includes(issueId) }).toStrictEqual({
    code: 'conflict',
    namesHolder: true,
  })
}

describe('file Claims API', () => {
  beforeEach<FileClaimTestContext>(setupClaimFixture)

  // B1: claim_files creates active claims; list_file_claims({issueId}) returns them
  // REST: 3 requests (claim, list, MCP list) — within RATE_LIMIT_API_MAX=5
  test<FileClaimTestContext>('b1: POST /api/file-claims creates active claims; GET list by issueId returns them', async ({
    issueFixture: { issueId, slug, token, workspaceId },
  }) => {
    const paths = ['src/foo.ts', 'src/bar.ts']
    const res = await claimFiles({ issueId, paths }, { slug, token })

    expect(res.status).toBe(201)

    const bodyShape = Schema.Struct({
      created: Schema.Array(Schema.Struct({ id: Schema.String, path: Schema.String })).pipe(Schema.mutable),
      overridden: Schema.Array(Schema.Unknown).pipe(Schema.mutable),
    })
    const body = await readNativeJson(res, bodyShape)

    expect({
      hasHolderOrRelease: body.created.some((claim) => hasHolderOrRelease(claim)),
      overridden: body.overridden,
      paths: body.created.map((claim) => claim.path).toSorted(),
    }).toStrictEqual({ hasHolderOrRelease: false, overridden: [], paths: ['src/bar.ts', 'src/foo.ts'] })

    const listRes = await listFileClaims({ issueId }, { slug, token })

    expect(listRes.status).toBe(200)

    const listBody = await readNativeJson(listRes, ClaimPathsResponse)
    const listedPaths = new Set(listBody.items.map((item) => item.path))

    expect({
      missingPaths: paths.filter((path) => !listedPaths.has(path)),
      hasHolderOrRelease: listBody.items.some((claim) => hasHolderOrRelease(claim)),
    }).toStrictEqual({ missingPaths: [], hasHolderOrRelease: false })

    await expectListedThroughMcp({ slug, token, workspaceId }, issueId)
  })
})

describe('file Claims API (continued)', () => {
  beforeEach<FileClaimTestContext>(setupClaimFixture)

  // B1: claim_files creates active claims; list_file_claims({issueId}) returns them
  // REST: 3 requests (claim, list, MCP list) — within RATE_LIMIT_API_MAX=5

  // B2: conflict on held path (force false) -> 409; batch does NOT partially claim
  // 4 requests (claim, conflict-claim, list other, MCP conflict) — within limit
  test<FileClaimTestContext>('b2: second claim on held path (force=false) returns 409 naming holder; batch stays atomic', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    // Claim one path in issue A
    await claimFiles({ issueId, paths: ['src/held.ts'] }, { slug, token })

    // Second issue
    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Issue 2' })

    // Try to claim [held, new] — should fail entirely
    const res = await claimFiles({ issueId: issue2.id, paths: ['src/held.ts', 'src/other.ts'] }, { slug, token })

    expect(res.status).toBe(409)

    const body = await readNativeJson(res, ErrorMessageResponse)

    expect(body.error).toContain(issueId)

    // Assert "src/other.ts" was NOT claimed (batch all-or-nothing)
    const listRes = await listFileClaims({ path: 'src/other.ts' }, { slug, token })
    const listBody = await readNativeJson(listRes, ClaimPathsResponse)

    expect(listBody.items).toHaveLength(0)

    await expectMcpConflict({ slug, token, workspaceId }, issueId, issue2.id)
  })

  // B3: force:true steals — prior released, new active, overridden list non-empty
  // 3 requests (claim, force-claim, list) — within limit
  test<FileClaimTestContext>('b3: force:true releases prior claim and creates new; overridden list contains prior claim', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    // Claim path in issue A
    await claimFiles({ issueId, paths: ['src/steal.ts'] }, { slug, token })

    // Second issue steals it
    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Issue 2' })
    const forceRes = await claimFiles({ issueId: issue2.id, paths: ['src/steal.ts'], force: true }, { slug, token })

    expect(forceRes.status).toBe(201)

    const forceBody = await readNativeJson(forceRes, ApiResults.apiClaimFiles)

    expect(forceBody).toMatchObject({
      created: [{ issueId: issue2.id }],
      overridden: [{ issueId, releaseReason: 'overridden' }],
    })
    expect(forceBody.created[0]).not.toHaveProperty('releasedAt')
    expect(forceBody.overridden[0].releasedAt).toBeGreaterThan(0)

    // Verify new holder via list
    const listRes = await listFileClaims({ path: 'src/steal.ts' }, { slug, token })
    const listBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ issueId: Schema.String })).pipe(Schema.mutable),
    })
    const listBody = await readNativeJson(listRes, listBodyShape)

    expect(listBody.items.map((item) => item.issueId)).toStrictEqual([issue2.id])
  })
})

describe('file claim release and ownership', () => {
  beforeEach<FileClaimTestContext>(setupClaimFixture)

  // B4a: release_files sets released_at; path becomes re-claimable
  // 3 requests (claim, release, re-claim) — within limit
  test<FileClaimTestContext>('b4a: release_files sets released_at and path becomes re-claimable', async ({
    issueFixture: { issueId, slug, token },
  }) => {
    await claimFiles({ issueId, paths: ['src/release-me.ts'] }, { slug, token })

    const releaseRes = await releaseFiles({ paths: ['src/release-me.ts'], issueId }, { slug, token })

    expect(releaseRes.status).toBe(200)

    const releaseBodyShape = Schema.Struct({
      count: Schema.Number,
      released: Schema.Array(Schema.Struct({ releasedAt: Schema.Number })).pipe(Schema.mutable),
    })
    const releaseBody = await readNativeJson(releaseRes, releaseBodyShape)

    expect(releaseBody.count).toBe(1)
    expect(releaseBody.released[0].releasedAt).toBeGreaterThan(0)

    // Should now be re-claimable
    const reclaimRes = await claimFiles({ issueId, paths: ['src/release-me.ts'] }, { slug, token })

    expect(reclaimRes.status).toBe(201)
  })
})

describe('file claim release and ownership (continued)', () => {
  beforeEach<FileClaimTestContext>(setupClaimFixture)

  // B4a: release_files sets released_at; path becomes re-claimable
  // 3 requests (claim, release, re-claim) — within limit

  // B4b: ending an agent session auto-releases that agent's claims; path becomes re-claimable
  // 5 requests (register-agent, claim, end-agent, list, re-claim) — at limit of 5
  test<FileClaimTestContext>('b4b: endAgent auto-releases agent file claims; path becomes re-claimable', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    // Register an agent session
    const agentRes = await fetchNativeApi('http://localhost/api/agents', {
      body: JSON.stringify({ name: 'test-agent-fc' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(agentRes.status).toBe(201)

    const agent = await readNativeJson(agentRes, IdResponse)

    // Claim a file as that agent
    const agentClaimRes = await claimFiles(
      { issueId, agentId: agent.id, paths: ['src/agent-file.ts'] },
      { slug, token },
    )

    expect(agentClaimRes.status).toBe(201)

    // End the agent session — should auto-release claims
    const endRes = await fetchNativeApi(`http://localhost/api/agents/${agent.id}/end`, {
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(endRes.status).toBe(200)

    // Claim should now be gone
    const listRes = await listFileClaims({ path: 'src/agent-file.ts' }, { slug, token })
    const listBody = await readNativeJson(listRes, ItemsResponse)

    expect(listBody.items).toHaveLength(0)

    // Path is re-claimable
    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'After agent end' })
    const reclaimRes = await claimFiles({ issueId: issue2.id, paths: ['src/agent-file.ts'] }, { slug, token })

    expect(reclaimRes.status).toBe(201)
  })

  // B5: list_file_claims({path}) returns holder across issues; tenant isolation
  // 3 requests (claim, list by path, list from other workspace) — within limit
  test<FileClaimTestContext>('b5: list_file_claims({path}) returns holder; claims in workspace X not visible from workspace Y', async ({
    issueFixture: { issueId, slug, token },
  }) => {
    await claimFiles({ issueId, paths: ['src/shared.ts'] }, { slug, token })

    // List by path — should identify the holder
    const listRes = await listFileClaims({ path: 'src/shared.ts' }, { slug, token })
    const listBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ issueId: Schema.String, path: Schema.String })).pipe(Schema.mutable),
    })
    const listBody = await readNativeJson(listRes, listBodyShape)

    expect(listBody.items).toHaveLength(1)
    expect(listBody.items[0].issueId).toBe(issueId)
    expect(listBody.items[0].path).toBe('src/shared.ts')

    // Tenant isolation: workspace Y should not see workspace X's claims
    const other = await seedFixture()
    const otherListRes = await listFileClaims(undefined, { slug: other.workspace.slug, token: other.token })

    expect(otherListRes.status).toBe(200)

    const otherBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ issueId: Schema.String })).pipe(Schema.mutable),
    })
    const otherBody = await readNativeJson(otherListRes, otherBodyShape)

    expect(otherBody.items.some((item) => item.issueId === issueId)).toBe(false)
  })
})

describe('file claim conflicts and notifications', () => {
  beforeEach<FileClaimTestContext>(setupClaimFixture)

  // PROJ-337: rejecting a conflicting claim inserts a claim_conflicts row (forced=0)
  // 1 request (claim) + setup claim already counted below — within limit
  test<FileClaimTestContext>('covers PROJ-337: rejecting a conflicting claim inserts a claim_conflicts row with forced=0', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    await claimFiles({ issueId, paths: ['src/conflict-log.ts'] }, { slug, token })

    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Rejected issue' })
    const res = await claimFiles({ issueId: issue2.id, paths: ['src/conflict-log.ts'] }, { slug, token })

    expect(res.status).toBe(409)

    const rows = await env.DB.prepare('SELECT * FROM claim_conflicts WHERE workspace_id = ? AND path = ?')
      .bind(workspaceId, 'src/conflict-log.ts')
      .all()

    expect(rows.results).toHaveLength(1)

    const [row] = rows.results

    expect(row.forced).toBe(0)
    expect(row.rejected_issue_id).toBe(issue2.id)
    expect(row.holding_issue_id).toBe(issueId)
  })

  // PROJ-337: rejecting a call where multiple paths are held records one row per contended path
  test<FileClaimTestContext>('covers PROJ-337: rejecting a multi-path claim records one row per contended path', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    await claimFiles({ issueId, paths: ['src/multi-a.ts', 'src/multi-b.ts'] }, { slug, token })

    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Multi rejected' })
    const res = await claimFiles(
      {
        issueId: issue2.id,
        paths: ['src/multi-a.ts', 'src/multi-b.ts'],
      },
      { slug, token },
    )

    expect(res.status).toBe(409)

    const rows = await env.DB.prepare(
      'SELECT path FROM claim_conflicts WHERE workspace_id = ? AND rejected_issue_id = ? AND forced = 0',
    )
      .bind(workspaceId, issue2.id)
      .all<{ path: string }>()
    const paths = rows.results.map((result) => result.path).toSorted()

    expect(paths).toStrictEqual(['src/multi-a.ts', 'src/multi-b.ts'])
  })

  // PROJ-337: force:true override inserts a claim_conflicts row (forced=1)
  test<FileClaimTestContext>('covers PROJ-337: force:true override inserts a claim_conflicts row with forced=1', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    await claimFiles({ issueId, paths: ['src/force-log.ts'] }, { slug, token })

    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Forcing issue' })
    const res = await claimFiles({ issueId: issue2.id, paths: ['src/force-log.ts'], force: true }, { slug, token })

    expect(res.status).toBe(201)

    const rows = await env.DB.prepare('SELECT * FROM claim_conflicts WHERE workspace_id = ? AND path = ?')
      .bind(workspaceId, 'src/force-log.ts')
      .all()

    expect(rows.results).toHaveLength(1)

    const [row] = rows.results

    expect(row.forced).toBe(1)
    expect(row.rejected_issue_id).toBe(issue2.id)
    expect(row.holding_issue_id).toBe(issueId)
  })

  // PROJ-337: a non-conflicting claim inserts no claim_conflicts rows
  test<FileClaimTestContext>('covers PROJ-337: a non-conflicting claim inserts no claim_conflicts rows', async ({
    issueFixture: { issueId, slug, token, workspaceId },
  }) => {
    const res = await claimFiles({ issueId, paths: ['src/no-conflict.ts'] }, { slug, token })

    expect(res.status).toBe(201)

    const rows = await env.DB.prepare('SELECT * FROM claim_conflicts WHERE workspace_id = ? AND path = ?')
      .bind(workspaceId, 'src/no-conflict.ts')
      .all()

    expect(rows.results).toHaveLength(0)
  })
})

describe('file claim notifications', () => {
  beforeEach<FileClaimTestContext>(setupClaimFixture)

  /*
   * PROJ-624: rejection (force=false) must not post any agent message — this was
   * previously mis-stated in the project's own docs as a message-posting path.
   */
  test<FileClaimTestContext>('covers PROJ-624: a rejected claim (force=false) posts no agent message to any scope', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    await claimFiles({ issueId, paths: ['src/no-message-on-reject.ts'] }, { slug, token })

    const issue2 = await seedIssue(workspaceId, projectId, userId, {
      title: 'Rejected, no message',
    })
    const res = await claimFiles({ issueId: issue2.id, paths: ['src/no-message-on-reject.ts'] }, { slug, token })

    expect(res.status).toBe(409)

    const holderMessages = await listMessagesForScope(`issue:${issueId}`, { slug, token })

    expect(holderMessages.items).toHaveLength(0)

    const rejectedMessages = await listMessagesForScope(`issue:${issue2.id}`, { slug, token })

    expect(rejectedMessages.items).toHaveLength(0)
  })

  test<FileClaimTestContext>('covers PROJ-635/624: force:true override posts a message to both the now-holding and the displaced issue', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    await claimFiles({ issueId, paths: ['src/message-on-force.ts'] }, { slug, token })

    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Force claims' })
    const forceRes = await claimFiles(
      { issueId: issue2.id, paths: ['src/message-on-force.ts'], force: true },
      { slug, token },
    )

    expect(forceRes.status).toBe(201)

    const messages = await listMessagesForScope(`issue:${issue2.id}`, { slug, token })
    expectClaimNotice(messages, ['src/message-on-force.ts', issueId])

    const priorHolderMessages = await listMessagesForScope(`issue:${issueId}`, { slug, token })
    expectClaimNotice(priorHolderMessages, ['src/message-on-force.ts', issue2.id])
  })

  test<FileClaimTestContext>('covers PROJ-635: force:true override on multiple paths held by the same issue posts one message per side, not one per path', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    await claimFiles(
      {
        issueId,
        paths: ['src/multi-a.ts', 'src/multi-b.ts', 'src/multi-c.ts'],
      },
      { slug, token },
    )

    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Force claims' })
    const forceRes = await claimFiles(
      { issueId: issue2.id, paths: ['src/multi-a.ts', 'src/multi-b.ts', 'src/multi-c.ts'], force: true },
      { slug, token },
    )

    expect(forceRes.status).toBe(201)

    const messages = await listMessagesForScope(`issue:${issue2.id}`, { slug, token })
    const paths = ['src/multi-a.ts', 'src/multi-b.ts', 'src/multi-c.ts']
    expectClaimNotice(messages, paths)

    const priorHolderMessages2 = await listMessagesForScope(`issue:${issueId}`, { slug, token })
    expectClaimNotice(priorHolderMessages2, paths)
  })
})
