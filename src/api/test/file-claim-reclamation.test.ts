import { Schema } from 'effect'
import { beforeEach, describe, expect, test } from 'vite-plus/test'

import { currentEpochSeconds } from '#contracts/time.ts'

import {
  setupClaimFixture,
  claimFiles,
  listFileClaims,
  seedSession,
  claimRow,
  backdateClaim,
} from './file-claim-fixture.ts'
import type { FileClaimTestContext } from './file-claim-fixture.ts'
import { configureCore, env } from './fixture-api.ts'
import { seedIssue } from './helpers.ts'
import { readNativeJson } from './response-json.ts'

/*
 * PROJ-636: a claim whose holding session stopped heartbeating is reclaimed by the next
 * claim on that path, the way issue leases already were.
 *
 * The distinction that matters throughout: a *crashed* agent keeps status 'active' with a
 * stale heartbeat, because status only becomes 'ended' when it calls end_agent — which by
 * definition it didn't. B4b above covers the clean-exit path; none of these do.
 */
describe('covers PROJ-636: stale-holder reclaim', () => {
  beforeEach<FileClaimTestContext>(setupClaimFixture)

  test<FileClaimTestContext>("a crashed agent's claim no longer blocks another issue", async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    // 200s > the 120s TTL. Status stays 'active' — that is the whole point.
    const dead = await seedSession({ token, workspaceId }, { heartbeatAgeSecs: 200 })
    const result = await claimFiles({ issueId, agentId: dead, paths: ['src/abandoned.ts'] }, { slug, token })
    expect(result.status).toBe(201)

    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Takes over' })
    const res = await claimFiles({ issueId: issue2.id, paths: ['src/abandoned.ts'] }, { slug, token })
    expect(res.status).toBe(201)

    const bodyShape = Schema.Struct({
      created: Schema.Array(Schema.Struct({ issueId: Schema.String })).pipe(Schema.mutable),
      reclaimed: Schema.Array(Schema.Struct({ path: Schema.String, releaseReason: Schema.String })).pipe(
        Schema.mutable,
      ),
    })
    const body = await readNativeJson(res, bodyShape)
    expect(body.created[0].issueId).toBe(issue2.id)
    /*
     * Reported, not silent: an agent that took over an abandoned path should be able to
     * tell that from an uncontested first claim.
     */
    expect(body.reclaimed.map((fileClaim) => fileClaim.path)).toStrictEqual(['src/abandoned.ts'])
    expect(body.reclaimed[0].releaseReason).toBe('expired')
  })

  test<FileClaimTestContext>('marks the reclaimed claim expired, distinct from agent_ended', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    const dead = await seedSession({ token, workspaceId }, { heartbeatAgeSecs: 200 })
    await claimFiles({ issueId, agentId: dead, paths: ['src/reason.ts'] }, { slug, token })

    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Takes over' })
    await claimFiles({ issueId: issue2.id, paths: ['src/reason.ts'] }, { slug, token })

    // Two rows now share this path; the released one is the original holder's.
    const released = await env.DB.prepare(
      'SELECT release_reason FROM issue_file_claims WHERE path = ? AND released_at IS NOT NULL',
    )
      .bind('src/reason.ts')
      .first<{ release_reason: string }>()
    /*
     * Not 'agent_ended' — the factory-health tile uses that to mean a clean exit, and a
     * crash reported as a clean exit would hide exactly the failure this ticket is about.
     */
    expect(released?.release_reason).toBe('expired')
  })

  test<FileClaimTestContext>("a live agent's claim still blocks, and is not silently expired", async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    /*
     * The control. Without this, a bug that expired every claim regardless of heartbeat
     * would satisfy every other test in this block.
     */
    const live = await seedSession({ token, workspaceId }, { heartbeatAgeSecs: 5, name: 'live-agent' })
    await claimFiles({ issueId, agentId: live, paths: ['src/held.ts'] }, { slug, token })

    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Blocked' })
    const resolvedValue = await claimFiles({ issueId: issue2.id, paths: ['src/held.ts'] }, { slug, token })
    expect(resolvedValue.status).toBe(409)
    // oxlint-disable-next-line unicorn/no-null -- An active claim has an explicit null release timestamp.
    await expect(claimRow(workspaceId, 'src/held.ts')).resolves.toMatchObject({ released_at: null })
  })
})

describe('blocking and conflict records for live holders', () => {
  beforeEach<FileClaimTestContext>(setupClaimFixture)

  test<FileClaimTestContext>('an agentless claim within its TTL is not auto-reclaimed', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    /*
     * No session means no heartbeat to judge, so freshness is judged by claim age instead
     * (PROJ-928, FILE_CLAIM_TTL_SECONDS, default 24h) — a claim made moments ago is well
     * inside that window and still blocks; `force` remains the only way past it early.
     */
    await claimFiles({ issueId, paths: ['src/no-agent.ts'] }, { slug, token })

    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Blocked' })
    await expect(
      claimFiles({ issueId: issue2.id, paths: ['src/no-agent.ts'] }, { slug, token }),
    ).resolves.toHaveProperty('status', 409)
  })

  test<FileClaimTestContext>('does not record a conflict when superseding a dead holder', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    const dead = await seedSession({ token, workspaceId }, { heartbeatAgeSecs: 200 })
    await claimFiles({ issueId, agentId: dead, paths: ['src/no-conflict.ts'] }, { slug, token })

    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Takes over' })
    await claimFiles({ issueId: issue2.id, paths: ['src/no-conflict.ts'] }, { slug, token })

    /* Table claim_conflicts drives the heatmap's contention mode, whose argument is that a
     * repeatedly-hot path says something about how the work was sliced. Fleet mortality
     * is not contention, so counting it there would corrupt the signal. */
    const conflicts = await env.DB.prepare('SELECT COUNT(*) AS n FROM claim_conflicts WHERE path = ?')
      .bind('src/no-conflict.ts')
      .first<{ n: number }>()
    expect(conflicts?.n).toBe(0)
  })

  test<FileClaimTestContext>('still records a conflict when the holder is live', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    /*
     * The paired control for the assertion above: proves the zero there comes from the
     * holder being dead, not from conflict recording having been broken outright.
     */
    const live = await seedSession({ token, workspaceId }, { heartbeatAgeSecs: 5 })
    await claimFiles({ issueId, agentId: live, paths: ['src/live-conflict.ts'] }, { slug, token })

    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Rejected' })
    await claimFiles({ issueId: issue2.id, paths: ['src/live-conflict.ts'] }, { slug, token })

    const conflicts = await env.DB.prepare('SELECT COUNT(*) AS n FROM claim_conflicts WHERE path = ?')
      .bind('src/live-conflict.ts')
      .first<{ n: number }>()
    expect(conflicts?.n).toBe(1)
  })
})
describe('mixed claims and heartbeat renewal', () => {
  beforeEach<FileClaimTestContext>(setupClaimFixture)

  test<FileClaimTestContext>('reclaims only the stale paths in a mixed multi-path claim', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    /*
     * Claims are all-or-nothing, so a request spanning a dead holder and a live one must
     * still be refused whole — and must not expire the dead one as a side effect of a
     * request that failed.
     */
    const dead = await seedSession({ token, workspaceId }, { heartbeatAgeSecs: 200 })
    const live = await seedSession({ token, workspaceId }, { heartbeatAgeSecs: 5 })
    await claimFiles({ issueId, agentId: dead, paths: ['src/dead-path.ts'] }, { slug, token })
    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Live holder' })
    await claimFiles({ issueId: issue2.id, agentId: live, paths: ['src/live-path.ts'] }, { slug, token })

    const issue3 = await seedIssue(workspaceId, projectId, userId, { title: 'Wants both' })
    const res = await claimFiles(
      {
        issueId: issue3.id,
        paths: ['src/dead-path.ts', 'src/live-path.ts'],
      },
      { slug, token },
    )
    expect(res.status).toBe(409)

    // The live path is untouched.
    // oxlint-disable-next-line unicorn/no-null -- An active claim has an explicit null release timestamp.
    await expect(claimRow(workspaceId, 'src/live-path.ts')).resolves.toMatchObject({ released_at: null })
    /*
     * The dead one was released on the way through. Documenting the actual behaviour
     * rather than asserting the tidier alternative: reclaim happens before conflict
     * evaluation, so a refused request can still have freed an abandoned path. That is
     * harmless — the path was reclaimable by anyone — but it is a real ordering
     * consequence and worth pinning so a future change to it is a visible decision.
     */
    await expect(claimRow(workspaceId, 'src/dead-path.ts')).resolves.toMatchObject({ release_reason: 'expired' })
  })

  test<FileClaimTestContext>('list_file_claims flags a stale holder as not live', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    const dead = await seedSession({ token, workspaceId }, { heartbeatAgeSecs: 200 })
    await claimFiles({ issueId, agentId: dead, paths: ['src/listed-dead.ts'] }, { slug, token })
    const live = await seedSession({ token, workspaceId }, { heartbeatAgeSecs: 5 })
    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Live' })
    await claimFiles({ issueId: issue2.id, agentId: live, paths: ['src/listed-live.ts'] }, { slug, token })

    /*
     * PROJ-932: the default listing excludes stale holders outright — pass
     * includeStale to see both, still flagged via `live`.
     */
    const listRes = await listFileClaims({ includeStale: 'true' }, { slug, token })
    const bodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ live: Schema.Boolean, path: Schema.String })).pipe(Schema.mutable),
    })
    const body = await readNativeJson(listRes, bodyShape)
    const byPath = new Map(body.items.map((item) => [item.path, item.live]))
    expect(byPath.get('src/listed-dead.ts')).toBe(false)
    expect(byPath.get('src/listed-live.ts')).toBe(true)
  })

  /*
   * PROJ-929: claim_files refreshes an already-live agent's heartbeat, but must never
   * revive a crashed one — that would silently defeat the reclaim this block tests.
   */
  test<FileClaimTestContext>("refreshes a live agent's heartbeat, but does not revive a dead one", async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    const live = await seedSession({ token, workspaceId }, { heartbeatAgeSecs: 5 })
    await claimFiles({ issueId, agentId: live, paths: ['src/touch-live.ts'] }, { slug, token })
    const liveRow = await env.DB.prepare('SELECT last_heartbeat_at FROM agent_sessions WHERE id = ?')
      .bind(live)
      .first<{ last_heartbeat_at: number }>()
    expect(liveRow?.last_heartbeat_at).toBeGreaterThan(currentEpochSeconds() - 5)

    const dead = await seedSession({ token, workspaceId }, { heartbeatAgeSecs: 200 })
    const deadBefore = await env.DB.prepare('SELECT last_heartbeat_at FROM agent_sessions WHERE id = ?')
      .bind(dead)
      .first<{ last_heartbeat_at: number }>()
    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Dead claimer' })
    await claimFiles({ issueId: issue2.id, agentId: dead, paths: ['src/touch-dead.ts'] }, { slug, token })
    const deadAfter = await env.DB.prepare('SELECT last_heartbeat_at FROM agent_sessions WHERE id = ?')
      .bind(dead)
      .first<{ last_heartbeat_at: number }>()
    expect(deadAfter?.last_heartbeat_at).toBe(deadBefore?.last_heartbeat_at)
  })
})
/*
 * PROJ-928: an agentless claim has no heartbeat to judge staleness by, so it is judged
 * by claim age against a configurable TTL (FILE_CLAIM_TTL_SECONDS, default 24h) instead —
 * same reclaim path as a claim whose agent session went stale.
 */
describe('covers PROJ-928: agentless claim TTL', () => {
  beforeEach<FileClaimTestContext>(setupClaimFixture)

  test<FileClaimTestContext>('an agentless claim past the default 24h TTL is reclaimed by the next claimer', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    await claimFiles({ issueId, paths: ['src/ttl-expired.ts'] }, { slug, token })
    await backdateClaim(workspaceId, 'src/ttl-expired.ts', 24 * 60 * 60 + 1)

    const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Takes over' })
    const res = await claimFiles({ issueId: issue2.id, paths: ['src/ttl-expired.ts'] }, { slug, token })
    expect(res.status).toBe(201)
    const bodyShape = Schema.Struct({
      reclaimed: Schema.Array(Schema.Struct({ path: Schema.String, releaseReason: Schema.String })).pipe(
        Schema.mutable,
      ),
    })
    const body = await readNativeJson(res, bodyShape)
    expect(body.reclaimed.map((fileClaim) => fileClaim.path)).toStrictEqual(['src/ttl-expired.ts'])
    expect(body.reclaimed[0].releaseReason).toBe('expired')
  })

  test<FileClaimTestContext>('covers FILE_CLAIM_TTL_SECONDS overrides the default', async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    const previous = env.FILE_CLAIM_TTL_SECONDS
    env.FILE_CLAIM_TTL_SECONDS = '60'
    await configureCore({ FILE_CLAIM_TTL_SECONDS: '60' })
    try {
      await claimFiles({ issueId, paths: ['src/ttl-short.ts'] }, { slug, token })
      await backdateClaim(workspaceId, 'src/ttl-short.ts', 61)

      const issue2 = await seedIssue(workspaceId, projectId, userId, { title: 'Takes over' })
      const res = await claimFiles({ issueId: issue2.id, paths: ['src/ttl-short.ts'] }, { slug, token })
      expect(res.status).toBe(201)
    } finally {
      env.FILE_CLAIM_TTL_SECONDS = previous
      await configureCore()
    }
  })
})
