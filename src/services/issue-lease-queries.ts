import { and, eq, gt, isNull } from 'drizzle-orm'
import { String, Predicate } from 'effect'
import { flattenError } from 'zod'

import { ListIssueLeasesSchema } from '#contracts/inputs/issue-leases.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'

import { visibleProjectPredicate } from './commands/access.ts'
import { ValidationError } from './commands/errors.ts'
import { resolveVisibleProjectIdParam } from './commands/projects.ts'
import type { ServiceCtx } from './commands/types.ts'

/*
 * Mirrors ACTIVE_TTL in services/agents.ts: a session (and therefore its leases)
 * is live only while it has heartbeat within this window. Kept separate from
 * agents.ts, which imports releaseLeasesForAgent from the lease commands.
 */
export const SESSION_TTL_SECONDS = 120

export const liveCutoff = (): number => currentEpochSeconds() - SESSION_TTL_SECONDS

export const liveSessionConditions = (cutoff = liveCutoff()) =>
  [eq(schema.agentSessions.status, 'active'), gt(schema.agentSessions.lastHeartbeatAt, cutoff)] as const

interface ListedIssueLease {
  id: string
  issueId: string
  issueRef: string
  agentSessionId: string
  agentName: string
  claimedAt: number
  live: boolean
}

/**
 * List active leases (released_at IS NULL) in the workspace, optionally scoped
 * to an issue, agent or project. Each row carries a `live` flag (false = the
 * holder stopped heartbeating and the lease is reclaimable) and the linked
 * issue's display ref (issueRef, e.g. "PROJ-857").
 *
 * PROJ-932: defaults to live entries only — an unreleased lease whose agent
 * session has gone stale (ended, or heartbeat past the TTL) is excluded unless
 * `includeStale` is set, restoring the pre-PROJ-932 behaviour of returning
 * every unreleased lease regardless of session health.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {unknown} raw The optional issue, agent and project filters and stale-session policy.
 * @returns {Promise<{items: ListedIssueLease[]}>}
 * The visible lease rows in claim order.
 */
export const listIssueLeases = async function listIssueLeases(
  ctx: ServiceCtx,
  raw: unknown,
): Promise<{ items: ListedIssueLease[] }> {
  const result = ListIssueLeasesSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(flattenError(result.error))
  }
  const { issueId, agentId, includeStale } = result.data
  const projectId = isNonEmptyText(result.data.projectId)
    ? await resolveVisibleProjectIdParam(ctx, result.data.projectId)
    : undefined

  const orm = drizzle(ctx.db, { schema })
  const cutoff = liveCutoff()

  const conditions = [
    eq(schema.issueLeases.workspaceId, ctx.workspaceId),
    isNull(schema.issueLeases.releasedAt),
    ...(Predicate.isNotNullish(issueId) && String.isNonEmpty(issueId) ? [eq(schema.issueLeases.issueId, issueId)] : []),
    ...(Predicate.isNotNullish(agentId) && String.isNonEmpty(agentId)
      ? [eq(schema.issueLeases.agentSessionId, agentId)]
      : []),
    ...(Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId)
      ? [eq(schema.issues.projectId, projectId)]
      : []),
    ...(includeStale === true ? [] : liveSessionConditions(cutoff)),
  ]

  /*
   * PROJ-316: a non-admin member only sees leases on issues whose project they
   * can access; owner/admin (predicate undefined) see every lease. Every lease is
   * joined to its issue below (issue_id is NOT NULL), so the predicate can take the
   * joined project id column directly instead of a correlated subquery.
   */
  const vis = visibleProjectPredicate(ctx, schema.issues.projectId)
  if (vis) {
    conditions.push(vis)
  }

  const rows = await orm
    .select({
      id: schema.issueLeases.id,
      issueId: schema.issueLeases.issueId,
      agentSessionId: schema.issueLeases.agentSessionId,
      agentName: schema.agentSessions.name,
      claimedAt: schema.issueLeases.claimedAt,
      sessionStatus: schema.agentSessions.status,
      sessionHeartbeat: schema.agentSessions.lastHeartbeatAt,
      projectKey: schema.projects.key,
      issueNumber: schema.issues.number,
    })
    .from(schema.issueLeases)
    .innerJoin(schema.agentSessions, eq(schema.issueLeases.agentSessionId, schema.agentSessions.id))
    .innerJoin(
      schema.issues,
      and(eq(schema.issueLeases.issueId, schema.issues.id), eq(schema.issues.workspaceId, ctx.workspaceId)),
    )
    .innerJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
    .where(and(...conditions))
    .orderBy(schema.issueLeases.claimedAt)

  const items = rows.map((row) => ({
    id: row.id,
    issueId: row.issueId,
    issueRef: `${row.projectKey}-${row.issueNumber}`,
    agentSessionId: row.agentSessionId,
    agentName: row.agentName,
    claimedAt: row.claimedAt,
    live: row.sessionStatus === 'active' && row.sessionHeartbeat > cutoff,
  }))

  return { items }
}
