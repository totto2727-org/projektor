import { and, eq, gt, isNull } from 'drizzle-orm'
import { String, Array, Iterable, Predicate } from 'effect'
import { flattenError } from 'zod'

import { MAX_MESSAGE_LENGTH } from '#contracts/inputs/agent-messages.ts'
import { ClaimFilesSchema, ListFileClaimsSchema, ReleaseFilesSchema } from '#contracts/inputs/file-claims.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { SECONDS_PER_DAY, currentEpochSeconds } from '#contracts/time.ts'
import { SQL_NULL, drizzle, schema } from '#db'
import {
  fileClaimAgentlessCutoff,
  listFileClaimsQuery,
  liveCutoff,
  loadActiveClaimsByPath,
} from '#services/file-claim-queries.ts'
import type { ActiveClaim } from '#services/file-claim-queries.ts'

import { assertIssueAccess } from './access.ts'
import { assertAgentSessionAccess } from './agent-identity.ts'
import { buildPostMessageStatements } from './agent-messages.ts'
import { ConflictError, ValidationError } from './errors.ts'
import { buildReleaseByIdsStatements, chunk, releaseValidatedFiles } from './file-claim-releases.ts'
import { resolveVisibleProjectIdParam } from './projects.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import { prepareQuery } from './sql.ts'
import type { ServiceCtx } from './types.ts'

/*
 * PROJ-929: a call that carries an already-live agentId implicitly refreshes that
 * session's heartbeat, so explicit heartbeat_agent calls become optional during a claim
 * loop. Local rather than imported from services/agents.ts for the same reason
 * SESSION_TTL_SECONDS is duplicated: agents.ts already imports from this file
 * (releaseClaimsForAgent), so importing back would cycle.
 *
 * Deliberately gated on the session being live ALREADY (status='active' AND heartbeat
 * > cutoff), not just active — otherwise this would revive a crashed agent's session
 * merely because some other issue's claim/release call happened to name its id, which
 * would silently defeat the PROJ-636 stale-holder reclaim this same file implements: a
 * dead session must stay reclaimable, not get its heartbeat bumped by a call that isn't
 * actually coming from it.
 */
const touchAgentHeartbeatIfLive = async function touchAgentHeartbeatIfLive(
  orm: ReturnType<typeof drizzle>,
  ctx: ServiceCtx,
  agentId: string,
): Promise<void> {
  const cutoff = liveCutoff()
  await orm
    .update(schema.agentSessions)
    .set({ lastHeartbeatAt: currentEpochSeconds() })
    .where(
      and(
        eq(schema.agentSessions.id, agentId),
        eq(schema.agentSessions.workspaceId, ctx.workspaceId),
        eq(schema.agentSessions.status, 'active'),
        gt(schema.agentSessions.lastHeartbeatAt, cutoff),
      ),
    )
}

/*
 * PROJ-928: an agentless claim (agentId null — see loadActiveClaimsByPath) has no
 * heartbeat to judge staleness by, so it used to be treated as live forever, reclaimable
 * only via `force`. This TTL bounds that: after it elapses since claimedAt, the claim is
 * reclaimed by the next claimer the same way a dead agent's claim is. Configurable via
 * FILE_CLAIM_TTL_SECONDS (default 24h); invalid/non-positive values fall back to it.
 *
 * Fix-up: the raw env value is parsed once, in ctxFromHono, into ctx.config —
 * never carried on ServiceCtx as a whole, which (PluginContext being shared by every
 * service and MCP/plugin handler) would otherwise hand every tool every secret and
 * binding. This function is exported so ctxFromHono can reuse the same parsing/default
 * without duplicating it.
 */
export { SECONDS_PER_DAY as DEFAULT_FILE_CLAIM_TTL_SECONDS } from '#contracts/time.ts'

export const parseFileClaimTtlSeconds = function parseFileClaimTtlSeconds(raw: string | undefined): number {
  const duration = Number(raw)
  return Number.isFinite(duration) && duration > 0 ? duration : SECONDS_PER_DAY
}

type FileClaimRow = typeof schema.issueFileClaims.$inferSelect
type CreatedClaim = Omit<FileClaimRow, 'id' | 'releasedAt' | 'releaseReason'> & {
  id: ReturnType<typeof crypto.randomUUID>
  releasedAt: null
}
interface FileClaimResult {
  created: CreatedClaim[]
  overridden: ActiveClaim[]
  reclaimed: (FileClaimRow & { releaseReason: string; releasedAt: number; live: boolean })[]
}

/*
 * PROJ-864: multi-row insert chunk sizes, calibrated per-statement for D1's 100-bound-param
 * cap with headroom — unlike services/sql.ts#inChunks, which is calibrated for single-param
 * IN-list queries, not multi-column inserts. More chunks costs nothing here: every statement
 * these produce is folded into one ctx.db.batch() call by the caller, so it's the number of
 * batch() calls that's bounded (the AC), not the number of statements inside one.
 */
// 7 cols/row
const CLAIM_INSERT_CHUNK_SIZE = 10
// 9 cols/row
const CONFLICT_INSERT_CHUNK_SIZE = 8
/*
 * PostMessageSchema's body cap: force-claim notifications are built server-side and
 * inserted without re-validation (buildPostMessageStatements), so they must respect it
 * themselves.
 *
 * Quoted, comma-separated paths, cut short with "…and N more" so the result (plus the
 * caller's `overhead` characters of surrounding text) fits within MAX_MESSAGE_LENGTH.
 */
const formatPathList = function formatPathList(paths: Readonly<string[]>, overhead: number): string {
  const max = MAX_MESSAGE_LENGTH - overhead
  let out = ''
  // oxlint-disable-next-line rules/no-for-loops -- Stop reading paths at the first one that would exceed the notification limit including the omitted count.
  for (const [index, path] of paths.entries()) {
    const next = out ? `${out}, "${path}"` : `"${path}"`
    const remainingIncludingCurrent = paths.length - index
    const tail = remainingIncludingCurrent > 1 ? `, …and ${remainingIncludingCurrent - 1} more` : ''
    if (next.length + tail.length > max) {
      return `${out}${out ? ', ' : ''}…and ${remainingIncludingCurrent} more`
    }
    out = next
  }
  return out
}

const formatClaimOverrideMessage = function formatClaimOverrideMessage(
  paths: Readonly<string[]>,
  render: (list: string) => string,
): string {
  const overhead = render('').length
  const pathList = formatPathList(paths, overhead)
  return render(pathList)
}

const buildConflictInsertStatements = function buildConflictInsertStatements(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  rows: Readonly<(typeof schema.claimConflicts.$inferInsert)[]>,
): D1PreparedStatement[] {
  return chunk(rows, CONFLICT_INSERT_CHUNK_SIZE).map((rowChunk) =>
    prepareQuery(ctx.db, orm.insert(schema.claimConflicts).values(rowChunk).toSQL()),
  )
}

const buildClaimInsertStatements = function buildClaimInsertStatements(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  rows: Readonly<(typeof schema.issueFileClaims.$inferInsert)[]>,
): D1PreparedStatement[] {
  return chunk(rows, CLAIM_INSERT_CHUNK_SIZE).map((rowChunk) =>
    prepareQuery(ctx.db, orm.insert(schema.issueFileClaims).values(rowChunk).toSQL()),
  )
}

const authorizeClaimHolders = async function authorizeClaimHolders(
  ctx: ServiceCtx,
  claimsByPath: Map<string, ActiveClaim>,
  force: boolean | undefined,
): Promise<void> {
  // oxlint-disable-next-line rules/no-for-loops -- Check distinct holders in first-seen order before recording conflicts or changing claims.
  for (const issue of new Set([...claimsByPath.values()].map((claim) => claim.issueId))) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A denied holder must stop later permission queries and claim writes.
    await assertIssueAccess(ctx, issue, force === true ? 'edit' : 'read')
  }
}

const rejectContendedClaims = async function rejectContendedClaims(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  {
    force,
    contended,
    statements,
    issueId,
    agentId,
    now,
  }: {
    force: boolean | undefined
    contended: { path: string; existing: ActiveClaim }[]
    statements: D1PreparedStatement[]
    issueId: string
    agentId: string | undefined
    now: number
  },
): Promise<void> {
  if (force !== true && Array.isArrayNonEmpty(contended)) {
    /*
     * Record every contended path (rejection is all-or-nothing, but each simultaneously
     * held path is its own contention signal for the heat map). The reclaim above and
     * these conflict records must persist even though the claim itself is rejected, so
     * they go out together before throwing.
     */
    statements.push(
      ...buildConflictInsertStatements(
        ctx,
        orm,
        contended.map(({ path, existing }) => ({
          id: crypto.randomUUID(),
          workspaceId: ctx.workspaceId,
          path,
          rejectedIssueId: issueId,
          rejectedAgentId: agentId ?? SQL_NULL,
          holdingIssueId: existing.issueId,
          holdingAgentId: existing.agentId,
          forced: 0,
          occurredAt: now,
        })),
      ),
    )
    await ctx.db.batch(statements)
    const [first] = contended
    const holderMessage = `Path "${first.path}" is held by issue ${first.existing.issueId}`
    throw new ConflictError(
      `${holderMessage}${isNonEmptyText(first.existing.agentId) ? ` (agent ${first.existing.agentId})` : ''}`,
    )
  }
}

const buildOverrides = function buildOverrides(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  {
    force,
    contended,
    statements,
    issueId,
    agentId,
    now,
  }: {
    force: boolean | undefined
    contended: { path: string; existing: ActiveClaim }[]
    statements: D1PreparedStatement[]
    issueId: string
    agentId: string | undefined
    now: number
  },
): ActiveClaim[] {
  const overridden: ActiveClaim[] = []
  if (force === true && Array.isArrayNonEmpty(contended)) {
    const displacedPaths = new Map<string, string[]>()
    Iterable.forEach(contended, ({ path, existing }) => {
      overridden.push({ ...existing, releasedAt: now, releaseReason: 'overridden' })
      const list = displacedPaths.get(existing.issueId) ?? []
      list.push(path)
      displacedPaths.set(existing.issueId, list)
    })
    statements.push(
      ...buildReleaseByIdsStatements(
        ctx,
        orm,
        contended.map(({ existing }) => existing.id),
        now,
        'overridden',
      ),
      ...buildConflictInsertStatements(
        ctx,
        orm,
        contended.map(({ path, existing }) => ({
          id: crypto.randomUUID(),
          workspaceId: ctx.workspaceId,
          path,
          rejectedIssueId: issueId,
          rejectedAgentId: agentId ?? SQL_NULL,
          holdingIssueId: existing.issueId,
          holdingAgentId: existing.agentId,
          forced: 1,
          occurredAt: now,
        })),
      ),
    )
    const messages: { scope: string; agentId?: string; body: string }[] = []
    Iterable.forEach(displacedPaths, ([displacedIssueId, displacedIssuePaths]) => {
      const toHolder = (list: string): string => `force-claimed ${list}, overriding issue ${displacedIssueId}`
      const toDisplaced = (list: string): string => `issue ${issueId} force-claimed ${list}, which this issue held`
      messages.push(
        {
          scope: `issue:${issueId}`,
          agentId: agentId ?? undefined,
          body: formatClaimOverrideMessage(displacedIssuePaths, toHolder),
        },
        {
          scope: `issue:${displacedIssueId}`,
          agentId: agentId ?? undefined,
          body: formatClaimOverrideMessage(displacedIssuePaths, toDisplaced),
        },
      )
    })
    statements.push(...buildPostMessageStatements(ctx, orm, messages))
  }

  return overridden
}

const prepareStaleReleases = function prepareStaleReleases(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  { claimsByPath, now }: { claimsByPath: Map<string, ActiveClaim>; now: number },
): { reclaimed: FileClaimResult['reclaimed']; statements: D1PreparedStatement[] } {
  /*
   * PROJ-636: split stale holders out before conflict evaluation — a dead holder neither
   * blocks the claim nor lands in claim_conflicts. Same semantics as before reclaimStaleClaims
   * was inlined here; the release itself is now just one statement folded into the batch
   * below instead of an immediate per-claim UPDATE.
   */
  const stale: ActiveClaim[] = []
  Iterable.forEach(claimsByPath, ([path, claim]) => {
    if (!claim.live) {
      stale.push(claim)
      claimsByPath.delete(path)
    }
  })
  const reclaimed = stale.map((claim) => ({ ...claim, releasedAt: now, releaseReason: 'expired' }))

  const statements: D1PreparedStatement[] = buildReleaseByIdsStatements(
    ctx,
    orm,
    stale.map((claim) => claim.id),
    now,
    'expired',
  )

  return { reclaimed, statements }
}

const authorizeClaimAgent = async function authorizeClaimAgent(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  agentId: string | undefined,
): Promise<void> {
  if (Predicate.isNotNullish(agentId) && String.isNonEmpty(agentId)) {
    await assertAgentSessionAccess(ctx, agentId)
    /*
     * PROJ-929: refresh the acting session's heartbeat if it's already live (see
     * touchAgentHeartbeatIfLive) — done even if the claim itself is later rejected below.
     */
    await touchAgentHeartbeatIfLive(orm, ctx, agentId)
  }
}

export const claimFiles = async function claimFiles(ctx: ServiceCtx, raw: unknown): Promise<FileClaimResult> {
  const result = ClaimFilesSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(flattenError(result.error))
  }
  const { issueId, agentId, force } = result.data
  /*
   * A path listed twice would insert two active claims on it in one batch, which the
   * active-claim unique index rejects (rolling the whole batch back). Claim it once,
   * keeping the caller's order.
   */
  const paths = [...new Set(result.data.paths)]

  const orm = drizzle(ctx.db, { schema })

  const projectId = await assertIssueAccess(ctx, issueId, 'edit')
  await authorizeClaimAgent(ctx, orm, agentId)

  // Pre-check all paths for active claims — all-or-nothing on conflict.
  const now = currentEpochSeconds()
  const claimsByPath = await loadActiveClaimsByPath(
    orm,
    ctx.workspaceId,
    paths,
    liveCutoff(),
    fileClaimAgentlessCutoff(ctx, now),
  )

  await authorizeClaimHolders(ctx, claimsByPath, force)

  const { reclaimed, statements } = prepareStaleReleases(ctx, orm, { claimsByPath, now })

  // Every path in this request that's still (genuinely) held once stale claims are excluded.
  const contended = paths.flatMap((path) => {
    const existing = claimsByPath.get(path)
    return Predicate.isNotNullish(existing) ? [{ path, existing }] : []
  })

  await rejectContendedClaims(ctx, orm, { force, contended, statements, issueId, agentId, now })

  /*
   * Force:true — release every contended claim and record the override, in the same batch
   * as everything else (no conflict is possible when force is false and contended is empty).
   */
  const overridden = buildOverrides(ctx, orm, { force, contended, statements, issueId, agentId, now })

  /*
   * Every field is caller-supplied or server-generated (id, timestamp), so the inserted
   * rows are built here directly — no RETURNING/re-SELECT needed (PROJ-864).
   */
  const created = paths.map((path) => ({
    id: crypto.randomUUID(),
    workspaceId: ctx.workspaceId,
    issueId,
    agentId: agentId ?? SQL_NULL,
    path,
    claimedAt: now,
    releasedAt: SQL_NULL,
  }))
  statements.push(...buildClaimInsertStatements(ctx, orm, created))

  await ctx.db.batch(statements)

  await broadcastWorkspaceEvent(ctx, {
    type: 'claims.created',
    projectId,
    data: { issueId, agentId, paths, count: created.length },
  })

  return { created, overridden, reclaimed }
}

/*
 * PROJ-334: "abandoned claim" for the factory-health tile — released because the
 * agent's session ended, not because the work was released deliberately.
 *
 * PROJ-636: this is no longer the only abandonment path. A claim whose holder stopped
 * heartbeating is reclaimed as `expired` by the next claim on the same path, so a crashed
 * agent no longer deadlocks its paths. Agent-end remains the *eager* path — it frees the
 * claim immediately rather than leaving it to the next claimant — and it is the one that
 * records `agent_ended` for the health tile, which distinguishes a clean exit from a crash.
 */
export const releaseClaimsForAgent = async function releaseClaimsForAgent(
  ctx: ServiceCtx,
  agentId: string,
): Promise<void> {
  const orm = drizzle(ctx.db, { schema })
  const now = currentEpochSeconds()

  await orm
    .update(schema.issueFileClaims)
    .set({ releaseReason: 'agent_ended', releasedAt: now })
    .where(
      and(
        eq(schema.issueFileClaims.workspaceId, ctx.workspaceId),
        eq(schema.issueFileClaims.agentId, agentId),
        isNull(schema.issueFileClaims.releasedAt),
      ),
    )
}

/**
 * Build (without executing) the UPDATE that releases every active file claim on an
 * issue when it moves to done/cancelled (PROJ-928), mirroring
 * buildReleaseLeaseForClosedIssueStatement — a closed issue shouldn't keep files claimed
 * against it. Distinct release_reason from releaseFiles' "released". Returned as a
 * statement so the caller (updateIssue) folds it into its single ctx.db.batch().
 *
 * @param {ServiceCtx} ctx Workspace context used to prepare the update.
 * @param {string} issueId Identifier of the closing issue.
 * @returns {D1PreparedStatement} An unexecuted D1 update for the caller's batch.
 */
export const buildReleaseClaimsForClosedIssueStatement = function buildReleaseClaimsForClosedIssueStatement(
  ctx: ServiceCtx,
  issueId: string,
): D1PreparedStatement {
  const orm = drizzle(ctx.db, { schema })
  const now = currentEpochSeconds()
  const update = orm.update(schema.issueFileClaims).set({ releaseReason: 'issue_closed', releasedAt: now })
  const activeClaims = and(
    eq(schema.issueFileClaims.workspaceId, ctx.workspaceId),
    eq(schema.issueFileClaims.issueId, issueId),
    isNull(schema.issueFileClaims.releasedAt),
  )
  const query = update.where(activeClaims).toSQL()
  return prepareQuery(ctx.db, query)
}

export const listFileClaims = async function listFileClaims(
  ctx: ServiceCtx,
  raw: unknown,
): ReturnType<typeof listFileClaimsQuery> {
  const result = ListFileClaimsSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(flattenError(result.error))
  }
  const { issueId, path, includeStale } = result.data
  const projectId = isNonEmptyText(result.data.projectId)
    ? await resolveVisibleProjectIdParam(ctx, result.data.projectId)
    : undefined
  return listFileClaimsQuery(ctx, { issueId, path, includeStale, projectId })
}

export const releaseFiles = async function releaseFiles(
  ctx: ServiceCtx,
  raw: unknown,
): ReturnType<typeof releaseValidatedFiles> {
  const result = ReleaseFilesSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(flattenError(result.error))
  }
  return releaseValidatedFiles(ctx, result.data)
}
