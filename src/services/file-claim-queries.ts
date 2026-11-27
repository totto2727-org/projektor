import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { String, Predicate } from 'effect'
import { flattenError } from 'zod'

import { ListFileClaimsSchema } from '#contracts/inputs/file-claims.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { SECONDS_PER_DAY, currentEpochSeconds } from '#contracts/time.ts'
import { SQLITE_TRUE, drizzle, schema } from '#db'

import { visibleProjectPredicate } from './commands/access.ts'
import { ValidationError } from './commands/errors.ts'
import { resolveVisibleProjectIdParam } from './commands/projects.ts'
import { selectInChunks } from './commands/sql.ts'
import type { ServiceCtx } from './commands/types.ts'

/*
 * PROJ-636: mirrors SESSION_TTL_SECONDS in services/issue-leases.ts, which in turn mirrors
 * ACTIVE_TTL in services/agents.ts. Kept local for the same reason theirs are: agents.ts
 * already imports releaseClaimsForAgent from here, so importing back would cycle.
 */
const SESSION_TTL_SECONDS = 120

export const liveCutoff = (): number => currentEpochSeconds() - SESSION_TTL_SECONDS

/*
 * The cutoff before which an agentless claim (no session to judge staleness by) counts as
 * stale — see DEFAULT_FILE_CLAIM_TTL_SECONDS/parseFileClaimTtlSeconds above. Shared by
 * claimFiles (stale-holder reclaim) and listFileClaims (default live-only filter and the
 * `live` flag) so the two definitions of "stale" can't drift apart.
 */
export const fileClaimAgentlessCutoff = function fileClaimAgentlessCutoff(ctx: ServiceCtx, now: number): number {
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
export type ActiveClaim = FileClaimRow & { live: boolean }
type ListedClaim = ActiveClaim & { issueRef: string }

// Claim-map iteration determines the order of holder authorization and stale releases.
export const loadActiveClaimsByPath = async function loadActiveClaimsByPath(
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
