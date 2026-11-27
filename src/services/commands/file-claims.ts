import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { String, Array, Iterable, Predicate } from 'effect'
import { flattenError } from 'zod'

import { MAX_MESSAGE_LENGTH } from '#contracts/inputs/agent-messages.ts'
import { ClaimFilesSchema, ListFileClaimsSchema, ReleaseFilesSchema } from '#contracts/inputs/file-claims.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { SECONDS_PER_DAY, currentEpochSeconds } from '#contracts/time.ts'
import { SQL_NULL, SQLITE_TRUE, drizzle, schema } from '#db'

import { assertIssueAccess, assertProjectAccess, visibleProjectPredicate } from './access.ts'
import { assertAgentSessionAccess } from './agent-identity.ts'
import { buildPostMessageStatements } from './agent-messages.ts'
import { ConflictError, ValidationError } from './errors.ts'
import { resolveVisibleProjectIdParam } from './projects.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import { selectInChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'

/*
 * PROJ-636: mirrors SESSION_TTL_SECONDS in services/issue-leases.ts, which in turn mirrors
 * ACTIVE_TTL in services/agents.ts. Kept local for the same reason theirs are: agents.ts
 * already imports releaseClaimsForAgent from here, so importing back would cycle.
 */
const SESSION_TTL_SECONDS = 120

const liveCutoff = (): number => currentEpochSeconds() - SESSION_TTL_SECONDS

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

/*
 * The cutoff before which an agentless claim (no session to judge staleness by) counts as
 * stale — see DEFAULT_FILE_CLAIM_TTL_SECONDS/parseFileClaimTtlSeconds above. Shared by
 * claimFiles (stale-holder reclaim) and listFileClaims (default live-only filter and the
 * `live` flag) so the two definitions of "stale" can't drift apart.
 */
const fileClaimAgentlessCutoff = function fileClaimAgentlessCutoff(ctx: ServiceCtx, now: number): number {
  return now - (ctx.config?.fileClaimTtlSeconds ?? SECONDS_PER_DAY)
}

/*
 * PROJ-932 fix-up: one SQL expression for "is this claim live", used both to filter
 * listFileClaims' default listing and to populate the `live` flag on every row it
 * returns — a single rule kept in one place so the filter and the flag can't silently
 * disagree. Evaluates to 1/0: an agentless claim is judged by claimedAt against the TTL
 * cutoff; an agent-linked claim by the session's status/heartbeat. Requires the query to
 * LEFT JOIN agent_sessions on issue_file_claims.agent_id, as listFileClaims does.
 */
const fileClaimLiveExpr = function fileClaimLiveExpr(cutoff: number, agentlessCutoff: number): SQL<number> {
  return sql<number>`(CASE
		WHEN ${schema.issueFileClaims.agentId} IS NULL THEN (${schema.issueFileClaims.claimedAt} > ${agentlessCutoff})
		ELSE (${schema.agentSessions.status} = 'active' AND ${schema.agentSessions.lastHeartbeatAt} > ${cutoff})
	END)`
}

type FileClaimRow = typeof schema.issueFileClaims.$inferSelect
type ActiveClaim = FileClaimRow & { live: boolean }
type CreatedClaim = Omit<FileClaimRow, 'id' | 'releasedAt' | 'releaseReason'> & {
  id: ReturnType<typeof crypto.randomUUID>
  releasedAt: null
}
type ReleasedClaim = Omit<FileClaimRow, 'releasedAt' | 'releaseReason'> & {
  releaseReason: string
  releasedAt: number
}
type ListedClaim = ActiveClaim & { issueRef: string }
interface FileClaimResult {
  created: CreatedClaim[]
  overridden: ActiveClaim[]
  reclaimed: (ReleasedClaim & { live: boolean })[]
}

// Claim-map iteration determines the order of holder authorization and stale releases.
const loadActiveClaimsByPath = async function loadActiveClaimsByPath(
  orm: ReturnType<typeof drizzle>,
  workspaceId: string,
  paths: string[],
  cutoff: number,
  agentlessCutoff: number,
): Promise<Map<string, ActiveClaim>> {
  const activeClaims = await selectInChunks(orm, paths, (chunk) =>
    orm
      /*
       * Columns enumerated rather than `.select()` because the session fields have to
       * come along; LEFT JOIN, not INNER, so an agentless claim still appears.
       */
      .select({
        id: schema.issueFileClaims.id,
        workspaceId: schema.issueFileClaims.workspaceId,
        issueId: schema.issueFileClaims.issueId,
        agentId: schema.issueFileClaims.agentId,
        path: schema.issueFileClaims.path,
        claimedAt: schema.issueFileClaims.claimedAt,
        releasedAt: schema.issueFileClaims.releasedAt,
        releaseReason: schema.issueFileClaims.releaseReason,
        sessionStatus: schema.agentSessions.status,
        sessionHeartbeat: schema.agentSessions.lastHeartbeatAt,
      })
      .from(schema.issueFileClaims)
      .leftJoin(schema.agentSessions, eq(schema.issueFileClaims.agentId, schema.agentSessions.id))
      .where(
        and(
          eq(schema.issueFileClaims.workspaceId, workspaceId),
          inArray(schema.issueFileClaims.path, chunk),
          isNull(schema.issueFileClaims.releasedAt),
        ),
      ),
  )
  return new Map(
    activeClaims.map(({ sessionStatus, sessionHeartbeat, ...claim }) => [
      claim.path,
      {
        ...claim,
        /* The agentId field is nullable — a claim can be made without a session, and the
         * agent_id FK is ON DELETE SET NULL. There is no heartbeat to judge those by,
         * so staleness is judged by claim age instead (PROJ-928): live until
         * FILE_CLAIM_TTL_SECONDS has elapsed since claimedAt, then reclaimable by the
         * next claimer just like a claim whose agent session went stale. */
        live: Predicate.isNullish(claim.agentId)
          ? claim.claimedAt > agentlessCutoff
          : sessionStatus === 'active' && (sessionHeartbeat ?? 0) > cutoff,
      },
    ]),
  )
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
// Single-param-per-item IN-list chunk size for id-keyed UPDATEs, mirroring services/sql.ts.
const ID_CHUNK_SIZE = 90

const toD1Statement = function toD1Statement(
  ctx: ServiceCtx,
  query: Readonly<{ sql: string; params: unknown[] }>,
): D1PreparedStatement {
  return ctx.db.prepare(query.sql).bind(...query.params)
}

const chunk = function chunk<T>(items: Readonly<T[]>, size: number): T[][] {
  if (Array.isReadonlyArrayEmpty(items)) {
    return []
  }
  const batchCount = Math.ceil(items.length / size)
  return Array.makeBy(batchCount, (batchIndex): T[] => {
    const offset = batchIndex * size
    return items.slice(offset, offset + size)
  })
}

/*
 * Builds (without executing) the UPDATEs that release a set of claims by id, all with the
 * same releasedAt/reason — used for stale-holder reclaim, force-override release and
 * releaseFiles. The workspace and still-active guards mean a claim another request
 * released in the meantime is left as that request wrote it; RETURNING id lets the
 * caller report only the rows this batch actually released (releasedIdsFrom below).
 */
const buildReleaseByIdsStatements = function buildReleaseByIdsStatements(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  ids: Readonly<string[]>,
  now: number,
  reason: string,
): D1PreparedStatement[] {
  return chunk(ids, ID_CHUNK_SIZE).map((idChunk) => {
    const update = orm.update(schema.issueFileClaims).set({ releaseReason: reason, releasedAt: now })
    const activeClaims = and(
      eq(schema.issueFileClaims.workspaceId, ctx.workspaceId),
      inArray(schema.issueFileClaims.id, idChunk),
      isNull(schema.issueFileClaims.releasedAt),
    )
    const query = update.where(activeClaims).returning({ id: schema.issueFileClaims.id }).toSQL()
    return toD1Statement(ctx, query)
  })
}

const releasedIdsFrom = function releasedIdsFrom(results: Readonly<D1Result<{ id: string }>[]>): Set<string> {
  return new Set(results.flatMap((result) => result.results.map((row) => row.id)))
}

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
    const remaining = paths.length - index - 1
    const tail = remaining > 0 ? `, …and ${remaining} more` : ''
    if (next.length + tail.length > max) {
      return `${out}${out ? ', ' : ''}…and ${paths.length - index} more`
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
    toD1Statement(ctx, orm.insert(schema.claimConflicts).values(rowChunk).toSQL()),
  )
}

const buildClaimInsertStatements = function buildClaimInsertStatements(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  rows: Readonly<(typeof schema.issueFileClaims.$inferInsert)[]>,
): D1PreparedStatement[] {
  return chunk(rows, CLAIM_INSERT_CHUNK_SIZE).map((rowChunk) =>
    toD1Statement(ctx, orm.insert(schema.issueFileClaims).values(rowChunk).toSQL()),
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

const findClaimsToRelease = async function findClaimsToRelease(
  orm: ReturnType<typeof drizzle>,
  ctx: ServiceCtx,
  { paths, issueId }: { paths: string[]; issueId: string | undefined },
): Promise<(FileClaimRow & { projectId: string })[]> {
  // Keep project and session checks in first-seen order across the path groups.
  return selectInChunks(orm, paths, (pathChunk) => {
    const conditions = [
      eq(schema.issueFileClaims.workspaceId, ctx.workspaceId),
      inArray(schema.issueFileClaims.path, pathChunk),
      isNull(schema.issueFileClaims.releasedAt),
    ]
    if (Predicate.isNotNullish(issueId) && String.isNonEmpty(issueId)) {
      conditions.push(eq(schema.issueFileClaims.issueId, issueId))
    }
    return orm
      .select({
        id: schema.issueFileClaims.id,
        workspaceId: schema.issueFileClaims.workspaceId,
        issueId: schema.issueFileClaims.issueId,
        agentId: schema.issueFileClaims.agentId,
        path: schema.issueFileClaims.path,
        claimedAt: schema.issueFileClaims.claimedAt,
        releasedAt: schema.issueFileClaims.releasedAt,
        releaseReason: schema.issueFileClaims.releaseReason,
        projectId: schema.issues.projectId,
      })
      .from(schema.issueFileClaims)
      .innerJoin(schema.issues, eq(schema.issueFileClaims.issueId, schema.issues.id))
      .where(and(...conditions))
  })
}

const authorizeClaimsToRelease = async function authorizeClaimsToRelease(
  ctx: ServiceCtx,
  toRelease: Awaited<ReturnType<typeof findClaimsToRelease>>,
): Promise<void> {
  // oxlint-disable-next-line rules/no-for-loops -- Check projects in first-seen order before checking sessions or releasing claims.
  for (const projectId of new Set(toRelease.map((claim) => claim.projectId))) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A denied project must stop later project and session checks and release writes.
    await assertProjectAccess(ctx, projectId, 'edit', { projectLoadedFromWorkspaceRow: true })
  }

  // oxlint-disable-next-line rules/no-for-loops -- Check each distinct nonempty agent in first-seen order before releasing claims.
  for (const agentId of new Set(toRelease.map((claim) => claim.agentId))) {
    if (Predicate.isNotNullish(agentId) && String.isNonEmpty(agentId)) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A denied session must stop later session queries and release writes.
      await assertAgentSessionAccess(ctx, agentId, { allowAdministrativeOverride: true })
    }
  }
}

const broadcastReleases = async function broadcastReleases(
  ctx: ServiceCtx,
  {
    releasedRows,
    issueId,
    paths,
    count,
  }: {
    releasedRows: (FileClaimRow & { projectId: string })[]
    issueId: string | undefined
    paths: string[]
    count: number
  },
): Promise<void> {
  /*
   * Stamp projectId on the broadcast. When issueId is provided there is exactly one
   * project; otherwise released rows may span projects, so fan out one event per project.
   */
  if (Predicate.isNotNullish(issueId) && String.isNonEmpty(issueId)) {
    await broadcastWorkspaceEvent(ctx, {
      type: 'claims.released',
      projectId: releasedRows[0].projectId,
      data: { issueId, paths, count },
    })
  } else {
    const grouped = new Map<string, string[]>()
    Iterable.forEach(releasedRows, (row) => {
      const list = grouped.get(row.projectId) ?? []
      list.push(row.path)
      grouped.set(row.projectId, list)
    })
    // oxlint-disable-next-line rules/no-for-loops -- Dispatch one release event per project in the order its first released claim was returned.
    for (const [projectId, projectPaths] of grouped) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Register each delivery with waitUntil before the next dispatch, or await settlement when waitUntil is absent.
      await broadcastWorkspaceEvent(ctx, {
        type: 'claims.released',
        projectId,
        data: { issueId, paths: projectPaths, count: projectPaths.length },
      })
    }
  }
}

const releasedClaimResults = function releasedClaimResults(
  releasedRows: (FileClaimRow & { projectId: string })[],
  now: number,
): ReleasedClaim[] {
  return releasedRows.map(({ projectId: _projectId, ...columns }) => ({
    ...columns,
    releasedAt: now,
    releaseReason: 'released',
  }))
}

export const releaseFiles = async function releaseFiles(
  ctx: ServiceCtx,
  raw: unknown,
): Promise<{ count: number; released: ReleasedClaim[] }> {
  const result = ReleaseFilesSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(flattenError(result.error))
  }
  const { paths, issueId } = result.data
  if (Predicate.isNotNullish(issueId) && String.isNonEmpty(issueId)) {
    await assertIssueAccess(ctx, issueId, 'edit')
  }

  const orm = drizzle(ctx.db, { schema })
  const now = currentEpochSeconds()

  const toRelease = await findClaimsToRelease(orm, ctx, { paths, issueId })

  if (Array.isArrayEmpty(toRelease)) {
    return { released: [], count: 0 }
  }

  await authorizeClaimsToRelease(ctx, toRelease)

  const releaseStatements = buildReleaseByIdsStatements(
    ctx,
    orm,
    toRelease.map((claim) => claim.id),
    now,
    'released',
  )
  const releasedIds = releasedIdsFrom(await ctx.db.batch<{ id: string }>(releaseStatements))

  /*
   * Every field is already known from the read above — the released row is just that
   * snapshot with releasedAt/releaseReason applied, so no re-SELECT is needed (PROJ-864).
   * Only rows this batch actually released count: one released by a concurrent request
   * between the read and the batch is someone else's release.
   */
  const releasedRows = toRelease.filter((row) => releasedIds.has(row.id))
  if (Array.isArrayEmpty(releasedRows)) {
    return { released: [], count: 0 }
  }
  const released = releasedClaimResults(releasedRows, now)

  await broadcastReleases(ctx, { releasedRows, issueId, paths, count: released.length })

  return fieldsInOrder([
    ['released', released],
    ['count', released.length],
  ])
}

const claimListConditions = function claimListConditions(
  ctx: ServiceCtx,
  liveExpr: SQL<number>,
  {
    issueId,
    path,
    projectId,
    includeStale,
  }: {
    issueId: string | undefined
    path: string | undefined
    projectId: string | undefined
    includeStale: boolean | undefined
  },
): SQL[] {
  const conditions = [
    eq(schema.issueFileClaims.workspaceId, ctx.workspaceId),
    isNull(schema.issueFileClaims.releasedAt),
  ]

  if (Predicate.isNotNullish(issueId) && String.isNonEmpty(issueId)) {
    conditions.push(eq(schema.issueFileClaims.issueId, issueId))
  }
  if (Predicate.isNotNullish(path) && String.isNonEmpty(path)) {
    conditions.push(eq(schema.issueFileClaims.path, path))
  }
  if (Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId)) {
    conditions.push(eq(schema.issues.projectId, projectId))
  }
  if (includeStale !== true) {
    conditions.push(eq(liveExpr, SQLITE_TRUE))
  }

  /*
   * PROJ-316: a non-admin member only sees claims on issues whose project they can
   * access; owner/admin (predicate undefined) see every claim. Every claim is joined to
   * its issue below (issue_id is NOT NULL), so the predicate can take the joined project
   * id column directly instead of a correlated subquery.
   */
  const vis = visibleProjectPredicate(ctx, schema.issues.projectId)
  if (vis) {
    conditions.push(vis)
  }

  return conditions
}

/**
 * PROJ-932: defaults to live entries only — an unreleased claim whose holder has gone
 * stale (agent-linked: session ended or heartbeat past the TTL; agentless: past
 * FILE_CLAIM_TTL_SECONDS since claimedAt) is excluded unless `includeStale` is set,
 * restoring the pre-PROJ-932 behaviour of returning every unreleased claim regardless
 * of holder health.
 *
 * @param {ServiceCtx} ctx Authorized workspace context used to apply project visibility.
 * @param {unknown} raw Unvalidated issue, path, project and liveness filters.
 * @returns {Promise<{ items: ListedClaim[] }>} Visible claims in claim-time order, with issue references and liveness flags.
 */
export const listFileClaims = async function listFileClaims(
  ctx: ServiceCtx,
  raw: unknown,
): Promise<{ items: ListedClaim[] }> {
  const result = ListFileClaimsSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(flattenError(result.error))
  }
  const { issueId, path, includeStale } = result.data
  const projectId = isNonEmptyText(result.data.projectId)
    ? await resolveVisibleProjectIdParam(ctx, result.data.projectId)
    : undefined

  const orm = drizzle(ctx.db, { schema })

  const cutoff = liveCutoff()
  const now = currentEpochSeconds()
  const agentlessCutoff = fileClaimAgentlessCutoff(ctx, now)
  /*
   * PROJ-636/928: one rule for "is this claim live" (see fileClaimLiveExpr), reused below
   * for both the default listing's filter and every row's `live` flag — false means the
   * holder stopped heartbeating (or, for an agentless claim, its TTL elapsed) and the next
   * claim on that path will reclaim it. Without it a reclaimable claim is indistinguishable
   * from a held one, which would make the self-healing the docs now describe unobservable.
   */
  const liveExpr = fileClaimLiveExpr(cutoff, agentlessCutoff)

  const conditions = claimListConditions(ctx, liveExpr, { issueId, path, projectId, includeStale })

  const rows = await orm
    .select({
      id: schema.issueFileClaims.id,
      workspaceId: schema.issueFileClaims.workspaceId,
      issueId: schema.issueFileClaims.issueId,
      agentId: schema.issueFileClaims.agentId,
      path: schema.issueFileClaims.path,
      claimedAt: schema.issueFileClaims.claimedAt,
      releasedAt: schema.issueFileClaims.releasedAt,
      releaseReason: schema.issueFileClaims.releaseReason,
      projectKey: schema.projects.key,
      issueNumber: schema.issues.number,
      live: liveExpr,
    })
    .from(schema.issueFileClaims)
    .leftJoin(schema.agentSessions, eq(schema.issueFileClaims.agentId, schema.agentSessions.id))
    .innerJoin(
      schema.issues,
      and(eq(schema.issueFileClaims.issueId, schema.issues.id), eq(schema.issues.workspaceId, ctx.workspaceId)),
    )
    .innerJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
    .where(and(...conditions))
    .orderBy(schema.issueFileClaims.claimedAt)

  const items = rows.map(({ projectKey, issueNumber, live, ...claim }) =>
    Object.assign(claim, {
      issueRef: `${projectKey}-${issueNumber}`,
      live: Boolean(live),
    }),
  )

  return { items }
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
  return toD1Statement(ctx, query)
}
