import { and, eq, gt, isNull } from 'drizzle-orm'
import { Effect, Predicate, Schema, String, identity } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { ClaimIssueSchema, ReleaseIssueSchema } from '#contracts/inputs/issue-leases.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'
import { isUniqueConstraintError } from '#services/errors.ts'
import { liveCutoff } from '#services/issue-lease-queries.ts'

import { assertIssueAccess } from './access.ts'
import { assertAgentSessionAccess, resolveAgentSessionId } from './agent-identity.ts'
import { ConflictError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import type { ServiceCtx } from './types.ts'

const coordinationUuid = SecureRandom.SecureRandom.use((service) => service.uuidV4())

/*
 * PROJ-253: per-project agent WIP cap, used when a project doesn't set its own
 * projects.agent_wip_limit.
 */

const DEFAULT_AGENT_WIP_LIMIT = 3
const NO_ROWS_INSERTED = 0

const liveSessionConditions = (cutoff = liveCutoff()) =>
  [eq(schema.agentSessions.status, 'active'), gt(schema.agentSessions.lastHeartbeatAt, cutoff)] as const

type IssueLeaseRow = typeof schema.issueLeases.$inferSelect
type IssueLease = Omit<IssueLeaseRow, 'releasedAt' | 'releaseReason'> & { releasedAt?: number; releaseReason?: string }

const readIssueLease = ({ releasedAt, releaseReason, ...lease }: IssueLeaseRow): IssueLease => ({
  ...lease,
  ...(Predicate.isNotNullish(releasedAt) && { releasedAt }),
  ...(Predicate.isNotNullish(releaseReason) && { releaseReason }),
})

// The project's agent WIP cap (its own agent_wip_limit, else the default).
export const fetchAgentWipCap = async function fetchAgentWipCap(
  orm: ReturnType<typeof drizzle>,
  ctx: ServiceCtx,
  projectId: string,
): Promise<number> {
  const project = await orm
    .select({ agentWipLimit: schema.projects.agentWipLimit })
    .from(schema.projects)
    .where(and(eq(schema.projects.id, projectId), eq(schema.projects.workspaceId, ctx.workspaceId)))
    .get()
  return project?.agentWipLimit ?? DEFAULT_AGENT_WIP_LIMIT
}

/*
 * The issue ids currently held by a live lease in this project — only used to build
 * a helpful error when a claim is rejected for hitting the cap.
 */
const liveLeaseHoldersForProject = async function liveLeaseHoldersForProject(
  orm: ReturnType<typeof drizzle>,
  ctx: ServiceCtx,
  { projectId, cutoff }: { projectId: string; cutoff: number },
): Promise<string[]> {
  const live = await orm
    .select({ issueId: schema.issueLeases.issueId })
    .from(schema.issueLeases)
    .innerJoin(schema.issues, eq(schema.issueLeases.issueId, schema.issues.id))
    .innerJoin(schema.agentSessions, eq(schema.issueLeases.agentSessionId, schema.agentSessions.id))
    .where(
      and(
        eq(schema.issueLeases.workspaceId, ctx.workspaceId),
        isNull(schema.issueLeases.releasedAt),
        eq(schema.issues.projectId, projectId),
        eq(schema.agentSessions.status, 'active'),
        gt(schema.agentSessions.lastHeartbeatAt, cutoff),
      ),
    )
  return live.map((lease) => lease.issueId)
}

/*
 * PROJ-929: a call that carries a live agentId implicitly refreshes that session's
 * heartbeat, so explicit heartbeat_agent calls become optional during a claim loop.
 * Verify the session against one cutoff before updating its heartbeat, so the touch
 * cannot revive a crashed agent's session. Return that same cutoff for the lease checks
 * below; the heartbeat timestamp is read separately after the session has passed.
 * Keep this local: agents.ts imports this module for releaseLeasesForAgent, so importing
 * back would create a cycle.
 */
const assertLiveAndTouchAgentSession = async function assertLiveAndTouchAgentSession(
  orm: ReturnType<typeof drizzle>,
  ctx: ServiceCtx,
  agentId: string,
): Promise<number> {
  const cutoff = liveCutoff()
  const session = await orm
    .select({
      status: schema.agentSessions.status,
      heartbeat: schema.agentSessions.lastHeartbeatAt,
    })
    .from(schema.agentSessions)
    .where(and(eq(schema.agentSessions.id, agentId), eq(schema.agentSessions.workspaceId, ctx.workspaceId)))
    .get()
  if (!session) {
    throw new NotFoundError('Agent session not found')
  }
  if (session.status !== 'active' || session.heartbeat <= cutoff) {
    throw new ValidationError(validationIssues(['Agent session is not live — heartbeat before claiming']))
  }
  await orm
    .update(schema.agentSessions)
    .set({ lastHeartbeatAt: currentEpochSeconds() })
    .where(
      and(
        eq(schema.agentSessions.id, agentId),
        eq(schema.agentSessions.workspaceId, ctx.workspaceId),
        eq(schema.agentSessions.status, 'active'),
      ),
    )
  return cutoff
}

/*
 * PROJ-929: batched counterpart to the heartbeat update in
 * assertLiveAndTouchAgentSession above, for callers (e.g. updateIssue) that need it folded
 * into their own ctx.db.batch() rather than executed on its own — same PROJ-870 convention
 * as buildReleaseLeaseForClosedIssueStatement.
 * Gated on status='active' AND heartbeat > cutoff (not just active) so it's a no-op for
 * an already-stale session, same reasoning as touchAgentHeartbeatIfLive in
 * file-claims.ts: the caller here has NOT already confirmed liveness the way
 * claimIssue's assertLiveAndTouchAgentSession call site has, so the guard must be explicit.
 */
export const buildTouchAgentHeartbeatIfLiveStatement = function buildTouchAgentHeartbeatIfLiveStatement(
  ctx: ServiceCtx,
  agentSessionId: string,
): D1PreparedStatement {
  const orm = drizzle(ctx.db, { schema })
  const query = orm
    .update(schema.agentSessions)
    .set({ lastHeartbeatAt: currentEpochSeconds() })
    .where(
      and(
        eq(schema.agentSessions.id, agentSessionId),
        eq(schema.agentSessions.workspaceId, ctx.workspaceId),
        ...liveSessionConditions(),
      ),
    )
    .toSQL()
  return ctx.db.prepare(query.sql).bind(...query.params)
}

/*
 * Is there already an active lease on this issue? Join the session to decide
 * whether it's a live conflict or a stale lease we can reclaim.
 */
const reclaimStaleLeaseOrThrow = async function reclaimStaleLeaseOrThrow(
  orm: ReturnType<typeof drizzle>,
  ctx: ServiceCtx,
  { issueId, cutoff, now }: { issueId: string; cutoff: number; now: number },
): Promise<void> {
  const existing = await orm
    .select({
      id: schema.issueLeases.id,
      agentSessionId: schema.issueLeases.agentSessionId,
      sessionStatus: schema.agentSessions.status,
      sessionHeartbeat: schema.agentSessions.lastHeartbeatAt,
    })
    .from(schema.issueLeases)
    .innerJoin(schema.agentSessions, eq(schema.issueLeases.agentSessionId, schema.agentSessions.id))
    .where(
      and(
        eq(schema.issueLeases.workspaceId, ctx.workspaceId),
        eq(schema.issueLeases.issueId, issueId),
        isNull(schema.issueLeases.releasedAt),
      ),
    )
    .get()
  if (!existing) {
    return
  }

  const live = existing.sessionStatus === 'active' && existing.sessionHeartbeat > cutoff
  if (live) {
    throw new ConflictError(`Issue is already leased by agent session ${existing.agentSessionId}`)
  }
  // Stale lease: the holder stopped heartbeating. Reclaim it.
  await orm
    .update(schema.issueLeases)
    .set({ releaseReason: 'expired', releasedAt: now })
    .where(eq(schema.issueLeases.id, existing.id))
}

const recordWipDenial = Effect.fn('recordWipDenial')(function* (
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  {
    projectId,
    issueId,
    agentId,
    now,
    cutoff,
    cap,
  }: { projectId: string; issueId: string; agentId: string; now: number; cutoff: number; cap: number },
) {
  const denial = ctx.db.prepare(
    'INSERT INTO wip_cap_denials (id, workspace_id, project_id, issue_id, agent_session_id, ' +
      'occurred_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
  const insert = denial.bind(yield* coordinationUuid, ctx.workspaceId, projectId, issueId, agentId, now)
  yield* Effect.promise(async () => insert.run())
  const held = yield* Effect.promise(async () => liveLeaseHoldersForProject(orm, ctx, { projectId, cutoff }))
  return yield* Effect.fail(
    new ConflictError(`Project agent WIP limit reached (${cap}); currently held: ${held.join(', ')}`),
  )
})

/**
 * Claim an issue for an agent session. Two independent atomicity guards, both
 * enforced inside a single INSERT so concurrent claims can't race (PROJ-290 —
 * D1 has no interactive transactions, and a read-then-insert let two claims each
 * see cap-1 and both proceed):
 *   1. Per-issue: the partial UNIQUE index on (workspace_id, issue_id) WHERE
 *      released_at IS NULL — at most one active lease per issue.
 *   2. Per-project WIP cap: the INSERT ... SELECT ... WHERE (live-lease count) <
 *      cap subquery is evaluated as part of the write statement (SQLite holds the
 *      db write lock), so a concurrent claim sees the other's just-inserted row
 *      and the count can't be undercounted.
 * A lease whose owning session has gone stale is reclaimed transparently first.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {unknown} raw The input containing the issue ID and optional agent session ID.
 * @returns {Effect.Effect<IssueLease, unknown>} The newly claimed lease.
 */
const decodeClaimIssue = Schema.decodeUnknownResult(ClaimIssueSchema)
const decodeReleaseIssue = Schema.decodeUnknownResult(ReleaseIssueSchema)

export const claimIssue = Effect.fn('claimIssue')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<IssueLease, unknown, SecureRandom.SecureRandom> {
  const data = yield* decodeEffectWith(decodeClaimIssue, raw)
  const { issueId } = data
  const projectId = yield* Effect.promise(async () => assertIssueAccess(ctx, issueId, 'edit'))
  // PROJ-894: an omitted agentId resolves to the credential's single live session.
  const agentId = yield* Effect.promise(async () => resolveAgentSessionId(ctx, data.agentId, { idField: 'agentId' }))

  const orm = drizzle(ctx.db, { schema })
  /*
   * PROJ-929: this call carries a live agentId, so it refreshes the session's heartbeat
   * (see assertLiveAndTouchAgentSession) — done even if the claim itself is later rejected below,
   * since the agent proved itself live regardless of whether this particular issue was
   * available.
   */
  const cutoff = yield* Effect.promise(async () => assertLiveAndTouchAgentSession(orm, ctx, agentId))
  const cap = yield* Effect.promise(async () => fetchAgentWipCap(orm, ctx, projectId))

  const now = currentEpochSeconds()
  yield* Effect.promise(async () => reclaimStaleLeaseOrThrow(orm, ctx, { issueId, cutoff, now }))

  const id = yield* coordinationUuid
  const insertLeaseIfBelowCap = async function insertLeaseIfBelowCap(): Promise<D1Result> {
    try {
      return await ctx.db
        .prepare(
          `INSERT INTO issue_leases (id, workspace_id, issue_id, agent_session_id, claimed_at)
				 SELECT ?, ?, ?, ?, ?
				 WHERE (
				   SELECT COUNT(*) FROM issue_leases il
				   JOIN issues i ON i.id = il.issue_id
				   JOIN agent_sessions s ON s.id = il.agent_session_id
				   WHERE il.workspace_id = ? AND il.released_at IS NULL
				     AND i.project_id = ? AND s.status = 'active' AND s.last_heartbeat_at > ?
				 ) < ?`,
        )
        .bind(id, ctx.workspaceId, issueId, agentId, now, ctx.workspaceId, projectId, cutoff, cap)
        .run()
    } catch (caughtError) {
      /*
       * Lost a genuine race: another claim inserted the active lease for THIS
       * issue first and the partial UNIQUE index rejected ours.
       */
      if (isUniqueConstraintError(caughtError)) {
        throw new ConflictError('Issue was just leased by another agent')
      }
      throw caughtError
    }
  }

  const { meta } = yield* Effect.promise(async () => insertLeaseIfBelowCap())

  // No row inserted and no UNIQUE violation ⇒ the WIP-cap guard subquery held.
  if (meta.changes === NO_ROWS_INSERTED) {
    /*
     * PROJ-342: record the denial — issue, project, timestamp, requesting agent —
     * so the factory-health tile has fault data instead of nothing tracked.
     */
    return yield* recordWipDenial(ctx, orm, { projectId, issueId, agentId, now, cutoff, cap })
  }

  const lease = yield* Effect.promise(async () => {
    const row = await orm.select().from(schema.issueLeases).where(eq(schema.issueLeases.id, id)).get()
    if (!row) {
      throw new NotFoundError('Issue lease not found')
    }
    return readIssueLease(row)
  })

  yield* Effect.promise(async () =>
    broadcastWorkspaceEvent(ctx, { type: 'lease.claimed', projectId, data: { issueId, agentId, id } }),
  )

  return lease
}, Effect.uninterruptible)

/**
 * Release the active lease on an issue, optionally only if held by `agentId`.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {unknown} raw The input containing the issue ID and optional holder session ID.
 * @returns {Effect.Effect<{ok: boolean}, unknown>} A success marker after the lease is released.
 */
export const releaseIssue = Effect.fn('releaseIssue')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  const { issueId, agentId } = yield* decodeEffectWith(decodeReleaseIssue, raw)
  const projectId = yield* Effect.tryPromise({
    catch: identity,
    try: async () => assertIssueAccess(ctx, issueId, 'edit'),
  })

  const orm = drizzle(ctx.db, { schema })
  const now = currentEpochSeconds()

  const conditions = [
    eq(schema.issueLeases.workspaceId, ctx.workspaceId),
    eq(schema.issueLeases.issueId, issueId),
    isNull(schema.issueLeases.releasedAt),
  ]
  if (Predicate.isNotNullish(agentId) && String.isNonEmpty(agentId)) {
    conditions.push(eq(schema.issueLeases.agentSessionId, agentId))
  }

  const active = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .select({
          id: schema.issueLeases.id,
          agentSessionId: schema.issueLeases.agentSessionId,
        })
        .from(schema.issueLeases)
        .where(and(...conditions))
        .get(),
  })
  if (!active) {
    return yield* Effect.fail(new NotFoundError('No active lease on this issue'))
  }
  yield* Effect.tryPromise({
    catch: identity,
    try: async () => assertAgentSessionAccess(ctx, active.agentSessionId, { allowAdministrativeOverride: true }),
  })

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .update(schema.issueLeases)
        .set({ releaseReason: 'released', releasedAt: now })
        .where(eq(schema.issueLeases.id, active.id)),
  })

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      broadcastWorkspaceEvent(ctx, {
        type: 'lease.released',
        projectId,
        data: { issueId, agentId },
      }),
  })

  return { ok: true }
}, Effect.uninterruptible)

/**
 * Build (without executing) the UPDATE that releases the active lease on an issue when
 * it moves to done/cancelled (PROJ-928) — an issue closed by any path (human or agent)
 * shouldn't keep blocking the fleet on a lease no one is still working. Distinct
 * release_reason from releaseIssue's "released" so the factory-health tile can tell a
 * deliberate release from a close-triggered one. Returned as a statement (PROJ-870
 * convention) so the caller (updateIssue) folds it into its single ctx.db.batch() instead
 * of spending an extra D1 round trip.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string} issueId The issue ID in the caller's workspace.
 * @returns {D1PreparedStatement} The bound lease-release update for the caller's batch.
 */
export const buildReleaseLeaseForClosedIssueStatement = function buildReleaseLeaseForClosedIssueStatement(
  ctx: ServiceCtx,
  issueId: string,
): D1PreparedStatement {
  const orm = drizzle(ctx.db, { schema })
  const now = currentEpochSeconds()
  const query = orm
    .update(schema.issueLeases)
    .set({ releaseReason: 'issue_closed', releasedAt: now })
    .where(
      and(
        eq(schema.issueLeases.workspaceId, ctx.workspaceId),
        eq(schema.issueLeases.issueId, issueId),
        isNull(schema.issueLeases.releasedAt),
      ),
    )
    .toSQL()
  return ctx.db.prepare(query.sql).bind(...query.params)
}

/**
 * Release every active lease held by an agent session (called when it ends).
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string} agentSessionId The agent session ID in the caller's workspace.
 */
export const releaseLeasesForAgent = async function releaseLeasesForAgent(
  ctx: ServiceCtx,
  agentSessionId: string,
): Promise<void> {
  const orm = drizzle(ctx.db, { schema })
  const now = currentEpochSeconds()

  await orm
    .update(schema.issueLeases)
    .set({ releaseReason: 'agent_ended', releasedAt: now })
    .where(
      and(
        eq(schema.issueLeases.workspaceId, ctx.workspaceId),
        eq(schema.issueLeases.agentSessionId, agentSessionId),
        isNull(schema.issueLeases.releasedAt),
      ),
    )
}

/**
 * The set of issue ids currently held by a LIVE lease (active row + live
 * session). Used by get_prioritized_issues' excludeClaimed filter.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @returns {Promise<Set<string>>} The issue IDs held by live sessions in the workspace.
 */
export const liveLeasedIssueIds = async function liveLeasedIssueIds(ctx: ServiceCtx): Promise<Set<string>> {
  const orm = drizzle(ctx.db, { schema })
  const rows = await orm
    .select({ issueId: schema.issueLeases.issueId })
    .from(schema.issueLeases)
    .innerJoin(schema.agentSessions, eq(schema.issueLeases.agentSessionId, schema.agentSessions.id))
    .where(
      and(
        eq(schema.issueLeases.workspaceId, ctx.workspaceId),
        isNull(schema.issueLeases.releasedAt),
        ...liveSessionConditions(),
      ),
    )
  return new Set(rows.map((row) => row.issueId))
}

/**
 * The review and done gate checks for a live lease, not session metadata or a
 * caller-supplied session identifier (PROJ-287).
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string} issueId The issue ID in the caller's workspace.
 * @returns {Promise<boolean>} Whether a live session holds the issue's active lease.
 */
export const issueHasLiveAgentLease = async function issueHasLiveAgentLease(
  ctx: ServiceCtx,
  issueId: string,
): Promise<boolean> {
  const orm = drizzle(ctx.db, { schema })
  const row = await orm
    .select({ id: schema.issueLeases.id })
    .from(schema.issueLeases)
    .innerJoin(schema.agentSessions, eq(schema.issueLeases.agentSessionId, schema.agentSessions.id))
    .where(
      and(
        eq(schema.issueLeases.workspaceId, ctx.workspaceId),
        eq(schema.issueLeases.issueId, issueId),
        isNull(schema.issueLeases.releasedAt),
        ...liveSessionConditions(),
      ),
    )
    .get()
  return Predicate.isNotNullish(row)
}

/**
 * The completion-report requirement applies only to issues that have been leased
 * by a session, even if the lease is now released or stale (PROJ-289).
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string} issueId The issue ID in the caller's workspace.
 * @returns {Promise<boolean>} Whether any agent lease exists in the issue's history.
 */
export const issueEverHadAgentLease = async function issueEverHadAgentLease(
  ctx: ServiceCtx,
  issueId: string,
): Promise<boolean> {
  const orm = drizzle(ctx.db, { schema })
  const row = await orm
    .select({ id: schema.issueLeases.id })
    .from(schema.issueLeases)
    .innerJoin(schema.agentSessions, eq(schema.issueLeases.agentSessionId, schema.agentSessions.id))
    .where(and(eq(schema.issueLeases.workspaceId, ctx.workspaceId), eq(schema.issueLeases.issueId, issueId)))
    .get()
  return Predicate.isNotNullish(row)
}

/**
 * Is `agentSessionId` a currently-live agent session (registered, status
 * "active", heartbeated within the TTL)? Unlike issueHasLiveAgentLease this
 * isn't about holding a lease on a specific issue — it's used by the PROJ-375
 * evidence-audit flag to tell an agent-initiated `done` transition from a
 * human one, so a caller can't get flagged/unflagged by a lease it released.
 * Still resistant to the "declare kind:human" spoof (issueHasLiveAgentLease's
 * docstring) because it doesn't look at kind at all — only that the session
 * is real and live. A caller can dodge the audit flag by omitting
 * agentSessionId entirely, same limitation the ticket accepts (PROJ-375: no
 * trusted CI/webhook verification here, audit-after-the-fact only).
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string} agentSessionId The agent session ID in the caller's workspace.
 * @returns {Promise<boolean>} Whether the session is active within the heartbeat window.
 */
export const isLiveAgentSessionId = async function isLiveAgentSessionId(
  ctx: ServiceCtx,
  agentSessionId: string,
): Promise<boolean> {
  const orm = drizzle(ctx.db, { schema })
  const row = await orm
    .select({ id: schema.agentSessions.id })
    .from(schema.agentSessions)
    .where(
      and(
        eq(schema.agentSessions.id, agentSessionId),
        eq(schema.agentSessions.workspaceId, ctx.workspaceId),
        ...liveSessionConditions(),
      ),
    )
    .get()
  return Predicate.isNotNullish(row)
}

export { listIssueLeases, SESSION_TTL_SECONDS } from '#services/issue-lease-queries.ts'
