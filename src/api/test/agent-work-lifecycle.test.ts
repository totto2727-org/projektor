import { assert, afterEach, beforeEach, describe, expect, test, vi } from '@effect/vitest'
import { Data, Schema, Iterable, Function } from 'effect'

import { startWork as startWorkDirect } from '#commands/agents.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { registerAgent, startWork, finishWork, seedAgentContext } from './agent-session-api-fixture.ts'
import type { AgentApiTestContext } from './agent-session-api-fixture.ts'
import { env } from './fixture-api.ts'
import { authHeaders, seedIssue } from './helpers.ts'
import { fetchNativeApi, nativeMcpRequest } from './native-fetch.ts'
import {
  readNativeMcpResultText,
  IdResponse,
  McpRpcResponse,
  RpcTextResponse,
  parseNativeMcpText,
  readNativeJson,
} from './response-json.ts'

class SimulatedD1Outage extends Data.TaggedError('SimulatedD1Outage')<{ message: string }> {}
const simulateEndAgentOutage = function simulateEndAgentOutage(): void {
  const origPrepare = env.DB.prepare.bind(env.DB)
  vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => {
    const stmt = origPrepare(sql)
    /*
     * Simulate a D1 outage specifically for endAgent's own status='ended' update
     * (its bind args carry "ended" as the new status), leaving every other query —
     * including the earlier successful claimIssue/claimFiles calls — untouched.
     */
    if (/update .*agent_sessions/u.test(sql.toLowerCase())) {
      const hasLiteralEnded = /status\s*=\s*'ended'/u.test(sql.toLowerCase())
      const origBind = stmt.bind.bind(stmt)
      vi.spyOn(stmt, 'bind').mockImplementation((...args: unknown[]) => {
        if (hasLiteralEnded || args.includes('ended')) {
          throw new SimulatedD1Outage({ message: 'simulated D1 outage during compensating endAgent' })
        }
        return origBind(...args)
      })
    }
    return stmt
  })
}

const mcpCall = async function mcpCall(
  { slug, token, workspaceId }: Pick<AgentApiTestContext['projectFixture'], 'slug' | 'token' | 'workspaceId'>,
  name: string,
  args: Record<string, unknown>,
): Promise<{ status: number; body: typeof McpRpcResponse.Type }> {
  const res = await fetchNativeApi(
    `http://localhost/mcp/${workspaceId}`,
    nativeMcpRequest(
      'tools/call',
      { arguments: args, name },
      {
        Authorization: `Bearer ${token}`,
        'X-Workspace-Slug': slug,
        'Content-Type': 'application/json',
      },
    ),
  )
  const body = await readNativeJson(res, McpRpcResponse)
  return { status: res.status, body }
}

describe('start work claims', () => {
  beforeEach<AgentApiTestContext>(seedAgentContext)

  test<AgentApiTestContext>('registers, claims the issue and files, and posts a start message in one call', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Start work' })

    const res = await startWork(
      { slug, token },
      {
        issue: issue.id,
        paths: ['src/a.ts', 'src/b.ts'],
        name: 'worker-1',
      },
    )

    expect(res.status).toBe(201)

    const bodyShape = Schema.Struct({
      claimedFiles: Schema.Array(Schema.Struct({ path: Schema.String })).pipe(Schema.mutable),
      lease: Schema.Struct({ issueId: Schema.String }),
      sessionId: Schema.String,
    })
    const body = await readNativeJson(res, bodyShape)

    expect(isNonEmptyText(body.sessionId)).toBe(true)
    expect({
      issueId: body.lease.issueId,
      paths: body.claimedFiles.map((claim) => claim.path).toSorted(),
    }).toStrictEqual({ issueId: issue.id, paths: ['src/a.ts', 'src/b.ts'] })

    const leaseRow = await env.DB.prepare(
      'SELECT agent_session_id FROM issue_leases WHERE issue_id = ? AND released_at IS NULL',
    )
      .bind(issue.id)
      .first<{ agent_session_id: string }>()

    expect(leaseRow?.agent_session_id).toBe(body.sessionId)

    const messages = await env.DB.prepare('SELECT body FROM agent_messages WHERE scope = ?')
      .bind(`issue:${issue.id}`)
      .all<{ body: string }>()

    expect(messages.results.some((result) => result.body.includes('started work'))).toBe(true)
  })
})

describe('start work claims (continued)', () => {
  beforeEach<AgentApiTestContext>(seedAgentContext)

  test<AgentApiTestContext>('works with no paths given', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'No paths' })
    const res = await startWork({ slug, token }, { issue: issue.id, name: 'worker-1' })

    expect(res.status).toBe(201)

    const body = await readNativeJson(
      res,
      Schema.Struct({ claimedFiles: Schema.Array(Schema.Unknown).pipe(Schema.mutable) }),
    )

    expect(body.claimedFiles).toStrictEqual([])
  })

  test<AgentApiTestContext>('is all-or-nothing: a lease conflict leaves no session, lease, or claim behind', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    expect.hasAssertions()

    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Contended' })
    const first = await startWork({ slug, token }, { issue: issue.id, name: 'worker-1' })

    expect(first.status).toBe(201)

    const second = await startWork(
      { slug, token },
      {
        issue: issue.id,
        paths: ['src/never-claimed.ts'],
        name: 'worker-2',
      },
    )

    // Same ConflictError as claim_issue today
    expect(second.status).toBe(409)

    const sessions = await env.DB.prepare("SELECT id, status FROM agent_sessions WHERE name = 'worker-2'").all<{
      id: string
      status: string
    }>()
    /*
     * The session was registered internally, then compensated — either absent, or
     * present but already ended, never left active.
     */
    Iterable.forEach(sessions.results, (result) => {
      expect(result.status).toBe('ended')
    })

    const claim = await env.DB.prepare('SELECT id FROM issue_file_claims WHERE path = ?')
      .bind('src/never-claimed.ts')
      .first()

    expect(claim).toBeNull()
  })

  /*
   * PROJ-929 review fix-up: the compensating endAgent() in startWork's catch block must
   * not let its own failure hide the original error, or silently crash the request.
   */
})

describe('compensating endAgent failure is isolated (PROJ-929 fix-up)', () => {
  beforeEach<AgentApiTestContext>(seedAgentContext)

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test<AgentApiTestContext>('rethrows the original conflict error even when the compensating endAgent call itself fails', async ({
    projectFixture: { projectId, userId, workspaceId },
  }) => {
    const issue1 = await seedIssue(workspaceId, projectId, userId, { title: 'Holds file' })
    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Wants file' })
    await runTestEffect(
      startWorkDirect(
        {
          db: env.DB,
          kv: env.KV,
          r2: env.R2,
          workspaceId,
          userId,
          role: 'owner',
          auth: { kind: 'human', method: 'dev' },
        },
        { issue: issue1.id, paths: ['src/contended.ts'], name: 'holder' },
      ),
    )

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(Function.constVoid)
    simulateEndAgentOutage()
    const ctx: ServiceCtx = {
      db: env.DB,
      kv: env.KV,
      r2: env.R2,
      workspaceId,
      userId,
      role: 'owner',
      auth: { kind: 'human', method: 'dev' },
    }

    await expect(
      runTestEffect(
        startWorkDirect(ctx, {
          issue: issue2.id,
          paths: ['src/contended.ts'],
          name: 'wants-it',
        }),
      ),
    ).rejects.toMatchObject({ kind: 'conflict' })

    // The compensating-cleanup failure was logged, not thrown or swallowed silently.
    expect(errorSpy.mock.calls.length).toBeGreaterThan(0)
  })
})

describe('work completion and cleanup', () => {
  beforeEach<AgentApiTestContext>(seedAgentContext)

  test<AgentApiTestContext>('is all-or-nothing: a file-claim conflict releases the lease it just took', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const issue1 = await seedIssue(workspaceId, projectId, userId, { title: 'Holds file' })
    const heldRes = await startWork(
      { slug, token },
      {
        issue: issue1.id,
        paths: ['src/contended.ts'],
        name: 'holder',
      },
    )

    expect(heldRes.status).toBe(201)

    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Wants file' })
    const res = await startWork(
      { slug, token },
      {
        issue: issue2.id,
        paths: ['src/contended.ts'],
        name: 'wants-it',
      },
    )

    // Same ConflictError as claim_files today
    expect(res.status).toBe(409)

    // The issue2 fixture never ended up with a live lease — the failed file claim rolled it back.
    const lease = await env.DB.prepare('SELECT id FROM issue_leases WHERE issue_id = ? AND released_at IS NULL')
      .bind(issue2.id)
      .first()

    expect(lease).toBeNull()
  })
})

describe('work completion and cleanup (continued)', () => {
  beforeEach<AgentApiTestContext>(seedAgentContext)

  test<AgentApiTestContext>('finish_work transitions the issue, releases everything, and ends the session', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Finish' })
    const started = await startWork({ slug, token }, { issue: issue.id, paths: ['src/finish.ts'], name: 'w' })
    const { sessionId } = await readNativeJson(started, Schema.Struct({ sessionId: Schema.String }))

    const res = await finishWork(
      { slug, token },
      {
        sessionId,
        issue: issue.id,
        status: 'done',
        completionReport: { summary: 'Done', verification: 'pnpm test' },
      },
    )

    expect(res.status).toBe(200)

    const issueRow = await env.DB.prepare('SELECT status FROM issues WHERE id = ?')
      .bind(issue.id)
      .first<{ status: string }>()

    expect(issueRow?.status).toBe('done')

    const lease = await env.DB.prepare('SELECT id FROM issue_leases WHERE issue_id = ? AND released_at IS NULL')
      .bind(issue.id)
      .first()

    expect(lease).toBeNull()

    const claim = await env.DB.prepare('SELECT id FROM issue_file_claims WHERE issue_id = ? AND released_at IS NULL')
      .bind(issue.id)
      .first()

    expect(claim).toBeNull()

    const session = await env.DB.prepare('SELECT status FROM agent_sessions WHERE id = ?')
      .bind(sessionId)
      .first<{ status: string }>()

    expect(session?.status).toBe('ended')
  })

  test<AgentApiTestContext>('finish_work with no status/completionReport just releases and ends the session', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'No transition' })
    const started = await startWork({ slug, token }, { issue: issue.id, name: 'w' })
    const { sessionId } = await readNativeJson(started, Schema.Struct({ sessionId: Schema.String }))

    const res = await finishWork({ slug, token }, { sessionId, issue: issue.id })

    expect(res.status).toBe(200)

    const issueRow = await env.DB.prepare('SELECT status FROM issues WHERE id = ?')
      .bind(issue.id)
      .first<{ status: string }>()

    // Unchanged
    expect(issueRow?.status).toBe('backlog')

    const session = await env.DB.prepare('SELECT status FROM agent_sessions WHERE id = ?')
      .bind(sessionId)
      .first<{ status: string }>()

    expect(session?.status).toBe('ended')
  })
})

describe('session heartbeat and MCP tools', () => {
  beforeEach<AgentApiTestContext>(seedAgentContext)

  test<AgentApiTestContext>("claim_issue (via start_work) refreshes the session's heartbeat", async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Heartbeat' })
    const before = currentEpochSeconds() - 100

    const res = await startWork({ slug, token }, { issue: issue.id, name: 'w' })
    const { sessionId } = await readNativeJson(res, Schema.Struct({ sessionId: Schema.String }))

    const session = await env.DB.prepare('SELECT last_heartbeat_at FROM agent_sessions WHERE id = ?')
      .bind(sessionId)
      .first<{ last_heartbeat_at: number }>()

    expect(session?.last_heartbeat_at).toBeGreaterThanOrEqual(before)
  })

  test<AgentApiTestContext>('covers MCP parity: start_work and finish_work work the same over MCP', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'MCP path' })

    const started = await mcpCall({ slug, token, workspaceId }, 'start_work', { issue: issue.id, name: 'mcp-worker' })

    expect(started.status).toBe(200)

    assert(Schema.is(RpcTextResponse)(started.body))
    const startedResult = parseNativeMcpText(
      readNativeMcpResultText(started.body.result),
      Schema.Struct({ sessionId: Schema.String }),
    )

    expect(isNonEmptyText(startedResult.sessionId)).toBe(true)

    const finished = await mcpCall({ slug, token, workspaceId }, 'finish_work', {
      sessionId: startedResult.sessionId,
      issue: issue.id,
      status: 'cancelled',
    })

    expect(finished.status).toBe(200)
    expect(finished.body.result?.isError).not.toBe(true)

    const issueRow = await env.DB.prepare('SELECT status FROM issues WHERE id = ?')
      .bind(issue.id)
      .first<{ status: string }>()

    expect(issueRow?.status).toBe('cancelled')
  })

  test<AgentApiTestContext>('the old tools still work standalone (register_agent/claim_issue/release_issue/end_agent)', async ({
    projectFixture: { projectId, slug, token, userId, workspaceId },
  }) => {
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Old path' })
    const reg = await registerAgent({ slug, token }, { name: 'old-style' })
    const { id: agentId } = await readNativeJson(reg, IdResponse)

    const claim = await fetchNativeApi(`http://localhost/api/issues/${issue.id}/claim`, {
      body: JSON.stringify({ agentId }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(claim.status).toBe(201)

    const end = await fetchNativeApi(`http://localhost/api/agents/${agentId}/end`, {
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(end.status).toBe(200)
  })
})
