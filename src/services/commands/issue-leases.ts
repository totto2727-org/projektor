import { Effect, Predicate, Schema, String, identity } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { ClaimIssueSchema, ReleaseIssueSchema } from '#contracts/inputs/issue-leases.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { d1Commands, runD1Query } from '#db/reylo.ts'
import { isUniqueConstraintError } from '#services/errors.ts'
import { liveCutoff } from '#services/issue-lease-queries.ts'

import { assertIssueAccess } from './access.ts'
import { assertAgentSessionAccess, resolveAgentSessionId } from './agent-identity.ts'
import { ConflictError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import findActiveLeaseForIssueAndAgentQuery from './sql/find-active-lease-for-issue-and-agent.sql'
import findActiveLeaseForIssueQuery from './sql/find-active-lease-for-issue.sql'
import findActiveLeaseWithSessionQuery from './sql/find-active-lease-with-session.sql'
import findAgentSessionLivenessQuery from './sql/find-agent-session-liveness.sql'
import findAnyIssueLeaseQuery from './sql/find-any-issue-lease.sql'
import findIssueLeaseByIdQuery from './sql/find-issue-lease-by-id.sql'
import findLiveAgentSessionQuery from './sql/find-live-agent-session.sql'
import findLiveIssueLeaseQuery from './sql/find-live-issue-lease.sql'
import findProjectWipLimitQuery from './sql/find-project-wip-limit.sql'
import listLiveLeaseHoldersForProjectQuery from './sql/list-live-lease-holders-for-project.sql'
import listLiveLeasedIssueIdsQuery from './sql/list-live-leased-issue-ids.sql'
import releaseIssueLeaseByIdQuery from './sql/release-issue-lease-by-id.sql'
import releaseLeasesForAgentQuery from './sql/release-leases-for-agent.sql'
import touchActiveAgentHeartbeatQuery from './sql/touch-active-agent-heartbeat.sql'
import type { ServiceCtx } from './types.ts'

const coordinationUuid = SecureRandom.SecureRandom.use((service) => service.uuidV4())

const DEFAULT_AGENT_WIP_LIMIT = 3
const NO_ROWS_INSERTED = 0

interface IssueLeaseRow {
  id: string
  workspaceId: string
  issueId: string
  agentSessionId: string
  claimedAt: number
  releasedAt: number | null
  releaseReason: string | null
}
type IssueLease = Omit<IssueLeaseRow, 'releasedAt' | 'releaseReason'> & { releasedAt?: number; releaseReason?: string }

const readIssueLease = ({ releasedAt, releaseReason, ...lease }: IssueLeaseRow): IssueLease => ({
  ...lease,
  ...(Predicate.isNotNullish(releasedAt) && { releasedAt }),
  ...(Predicate.isNotNullish(releaseReason) && { releaseReason }),
})

// The project's agent WIP cap (its own agent_wip_limit, else the default).
export const fetchAgentWipCap = async function fetchAgentWipCap(
  db: D1Database,
  workspaceId: string,
  projectId: string,
): Promise<number> {
  const project = await runD1Query(db, findProjectWipLimitQuery, { projectId, workspaceId })
  return project?.agentWipLimit ?? DEFAULT_AGENT_WIP_LIMIT
}

const liveLeaseHoldersForProject = (
  ctx: ServiceCtx,
  { projectId, cutoff }: { projectId: string; cutoff: number },
): Effect.Effect<string[]> =>
  d1Commands(ctx.db)
    .run(listLiveLeaseHoldersForProjectQuery, { cutoff, projectId, workspaceId: ctx.workspaceId })
    .pipe(Effect.map((rows) => rows.map((lease) => lease.issueId)))

const assertLiveAndTouchAgentSession = Effect.fn('assertLiveAndTouchAgentSession')(function* (
  ctx: ServiceCtx,
  agentId: string,
): Effect.fn.Return<number, NotFoundError | ValidationError> {
  const cutoff = liveCutoff()
  const commands = d1Commands(ctx.db)
  const session = yield* commands.run(findAgentSessionLivenessQuery, { agentId, workspaceId: ctx.workspaceId })
  if (!session) {
    return yield* Effect.fail(new NotFoundError('Agent session not found'))
  }
  if (session.status !== 'active' || session.heartbeat <= cutoff) {
    return yield* Effect.fail(
      new ValidationError(validationIssues(['Agent session is not live — heartbeat before claiming'])),
    )
  }
  yield* commands.run(touchActiveAgentHeartbeatQuery, {
    agentId,
    now: currentEpochSeconds(),
    workspaceId: ctx.workspaceId,
  })
  return cutoff
})

export const buildTouchAgentHeartbeatIfLiveStatement = function buildTouchAgentHeartbeatIfLiveStatement(
  ctx: ServiceCtx,
  agentSessionId: string,
): D1PreparedStatement {
  return ctx.db
    .prepare(
      "UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ? AND workspace_id = ? AND status = 'active' AND last_heartbeat_at > ?",
    )
    .bind(currentEpochSeconds(), agentSessionId, ctx.workspaceId, liveCutoff())
}

const reclaimStaleLeaseOrThrow = Effect.fn('reclaimStaleLeaseOrThrow')(function* (
  ctx: ServiceCtx,
  { issueId, cutoff, now }: { issueId: string; cutoff: number; now: number },
): Effect.fn.Return<void, ConflictError> {
  const commands = d1Commands(ctx.db)
  const existing = yield* commands.run(findActiveLeaseWithSessionQuery, { issueId, workspaceId: ctx.workspaceId })
  if (!existing) {
    return
  }

  const live = existing.sessionStatus === 'active' && existing.sessionHeartbeat > cutoff
  if (live) {
    yield* Effect.fail(new ConflictError(`Issue is already leased by agent session ${existing.agentSessionId}`))
    return
  }
  if (Predicate.isNotNullish(existing.id)) {
    yield* commands.run(releaseIssueLeaseByIdQuery, { id: existing.id, releaseReason: 'expired', releasedAt: now })
  }
})

const recordWipDenial = Effect.fn('recordWipDenial')(function* (
  ctx: ServiceCtx,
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
  const held = yield* liveLeaseHoldersForProject(ctx, { cutoff, projectId })
  return yield* Effect.fail(
    new ConflictError(`Project agent WIP limit reached (${cap}); currently held: ${held.join(', ')}`),
  )
})

const decodeClaimIssue = Schema.decodeUnknownResult(ClaimIssueSchema)
const decodeReleaseIssue = Schema.decodeUnknownResult(ReleaseIssueSchema)

export const claimIssue = Effect.fn('claimIssue')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<IssueLease, unknown, SecureRandom.SecureRandom> {
  const data = yield* decodeEffectWith(decodeClaimIssue, raw)
  const { issueId } = data
  const projectId = yield* Effect.tryPromise({
    catch: identity,
    try: async () => assertIssueAccess(ctx, issueId, 'edit'),
  })
  const agentId = yield* Effect.tryPromise({
    catch: identity,
    try: async () => resolveAgentSessionId(ctx, data.agentId, { idField: 'agentId' }),
  })

  const cutoff = yield* assertLiveAndTouchAgentSession(ctx, agentId)
  const cap = yield* Effect.promise(async () => fetchAgentWipCap(ctx.db, ctx.workspaceId, projectId))

  const now = currentEpochSeconds()
  yield* reclaimStaleLeaseOrThrow(ctx, { cutoff, issueId, now })

  const id = yield* coordinationUuid
  const { meta } = yield* Effect.tryPromise({
    catch: (caughtError) =>
      isUniqueConstraintError(caughtError) ? new ConflictError('Issue was just leased by another agent') : caughtError,
    try: async () =>
      ctx.db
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
        .run(),
  })

  if (meta.changes === NO_ROWS_INSERTED) {
    return yield* recordWipDenial(ctx, { agentId, cap, cutoff, issueId, now, projectId })
  }

  const row = yield* d1Commands(ctx.db).run(findIssueLeaseByIdQuery, { id })
  if (!row) {
    return yield* Effect.fail(new NotFoundError('Issue lease not found'))
  }
  const lease = readIssueLease(row)

  yield* Effect.promise(async () =>
    broadcastWorkspaceEvent(ctx, { type: 'lease.claimed', projectId, data: { issueId, agentId, id } }),
  )

  return lease
}, Effect.uninterruptible)

export const releaseIssue = Effect.fn('releaseIssue')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  const { issueId, agentId } = yield* decodeEffectWith(decodeReleaseIssue, raw)
  const projectId = yield* Effect.tryPromise({
    catch: identity,
    try: async () => assertIssueAccess(ctx, issueId, 'edit'),
  })

  const commands = d1Commands(ctx.db)
  const now = currentEpochSeconds()

  const active =
    Predicate.isNotNullish(agentId) && String.isNonEmpty(agentId)
      ? yield* commands.run(findActiveLeaseForIssueAndAgentQuery, {
          agentId,
          issueId,
          workspaceId: ctx.workspaceId,
        })
      : yield* commands.run(findActiveLeaseForIssueQuery, {
          issueId,
          workspaceId: ctx.workspaceId,
        })
  if (!active || Predicate.isNullish(active.id)) {
    return yield* Effect.fail(new NotFoundError('No active lease on this issue'))
  }
  yield* Effect.tryPromise({
    catch: identity,
    try: async () => assertAgentSessionAccess(ctx, active.agentSessionId, { allowAdministrativeOverride: true }),
  })

  yield* commands.run(releaseIssueLeaseByIdQuery, {
    id: active.id,
    releaseReason: 'released',
    releasedAt: now,
  })

  yield* Effect.promise(async () =>
    broadcastWorkspaceEvent(ctx, {
      type: 'lease.released',
      projectId,
      data: { issueId, agentId },
    }),
  )

  return { ok: true }
}, Effect.uninterruptible)

export const buildReleaseLeaseForClosedIssueStatement = function buildReleaseLeaseForClosedIssueStatement(
  ctx: ServiceCtx,
  issueId: string,
): D1PreparedStatement {
  return ctx.db
    .prepare(
      "UPDATE issue_leases SET release_reason = 'issue_closed', released_at = ? WHERE workspace_id = ? AND issue_id = ? AND released_at IS NULL",
    )
    .bind(currentEpochSeconds(), ctx.workspaceId, issueId)
}

export const releaseLeasesForAgent = async function releaseLeasesForAgent(
  ctx: ServiceCtx,
  agentSessionId: string,
): Promise<void> {
  await runD1Query(ctx.db, releaseLeasesForAgentQuery, {
    agentSessionId,
    releasedAt: currentEpochSeconds(),
    workspaceId: ctx.workspaceId,
  })
}

export const liveLeasedIssueIds = async function liveLeasedIssueIds(ctx: ServiceCtx): Promise<Set<string>> {
  const rows = await runD1Query(ctx.db, listLiveLeasedIssueIdsQuery, {
    cutoff: liveCutoff(),
    workspaceId: ctx.workspaceId,
  })
  return new Set(rows.map((row) => row.issueId))
}

export const issueHasLiveAgentLease = async function issueHasLiveAgentLease(
  ctx: ServiceCtx,
  issueId: string,
): Promise<boolean> {
  const row = await runD1Query(ctx.db, findLiveIssueLeaseQuery, {
    cutoff: liveCutoff(),
    issueId,
    workspaceId: ctx.workspaceId,
  })
  return Predicate.isNotNullish(row)
}

export const issueEverHadAgentLease = async function issueEverHadAgentLease(
  ctx: ServiceCtx,
  issueId: string,
): Promise<boolean> {
  const row = await runD1Query(ctx.db, findAnyIssueLeaseQuery, {
    issueId,
    workspaceId: ctx.workspaceId,
  })
  return Predicate.isNotNullish(row)
}

export const isLiveAgentSessionId = async function isLiveAgentSessionId(
  ctx: ServiceCtx,
  agentSessionId: string,
): Promise<boolean> {
  const row = await runD1Query(ctx.db, findLiveAgentSessionQuery, {
    agentSessionId,
    cutoff: liveCutoff(),
    workspaceId: ctx.workspaceId,
  })
  return Predicate.isNotNullish(row)
}

export { listIssueLeases, SESSION_TTL_SECONDS } from '#services/issue-lease-queries.ts'
