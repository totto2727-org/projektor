import { Array, Effect, Predicate, String } from 'effect'

import { SECONDS_PER_DAY, agentSessionHeartbeatCutoff, currentEpochSeconds } from '#contracts/time.ts'
import { SQLITE_TRUE } from '#db'
import { d1Queries, runDynamicD1All } from '#db/reylo.ts'
import type { SqlPredicate } from '#db/reylo.ts'

import { visibleProjectPredicate } from './commands/access.ts'
import type { ServiceCtx } from './commands/types.ts'
import type { DataQueryError } from './errors.ts'
import loadActiveClaimsByPathSql from './sql/load-active-claims-by-path.sql'

const fileClaimAgentlessCutoff = function fileClaimAgentlessCutoff(ctx: ServiceCtx, now: number): number {
  return now - (ctx.config?.fileClaimTtlSeconds ?? SECONDS_PER_DAY)
}

export interface FileClaimRow {
  id: string
  workspaceId: string
  issueId: string
  agentId: string | null
  path: string
  claimedAt: number
}

export type FileClaim = Omit<FileClaimRow, 'agentId'> & { agentId?: string }

export const readFileClaim = (claim: FileClaimRow): FileClaim => ({
  claimedAt: claim.claimedAt,
  id: claim.id,
  issueId: claim.issueId,
  path: claim.path,
  workspaceId: claim.workspaceId,
  ...(Predicate.isNotNullish(claim.agentId) ? { agentId: claim.agentId } : undefined),
})

export type ReleasedClaim = FileClaim & { releasedAt: number; releaseReason: string }
export type ActiveClaim = FileClaim & { live: boolean }
type ListedClaim = ActiveClaim & { issueRef: string }

interface ListedClaimRow extends FileClaimRow {
  projectKey: string
  issueNumber: number
  live: number
}

export const loadActiveClaimsByPath = function loadActiveClaimsByPath(
  ctx: ServiceCtx,
  paths: string[],
  now: number,
): Effect.Effect<Map<string, ActiveClaim>, DataQueryError> {
  if (Array.isReadonlyArrayEmpty(paths)) {
    return Effect.succeed(new Map<string, ActiveClaim>())
  }
  const cutoff = agentSessionHeartbeatCutoff()
  const agentlessCutoff = fileClaimAgentlessCutoff(ctx, now)
  return d1Queries(ctx.db)
    .run('loadActiveClaimsByPath', loadActiveClaimsByPathSql, {
      pathsJson: JSON.stringify(paths),
      workspaceId: ctx.workspaceId,
    })
    .pipe(
      Effect.map(
        (activeClaims) =>
          new Map(
            activeClaims.map((claim) => [
              claim.path,
              {
                ...readFileClaim({ ...claim, id: claim.id ?? '' }),
                live: Predicate.isNullish(claim.agentId)
                  ? claim.claimedAt > agentlessCutoff
                  : claim.sessionStatus === 'active' &&
                    Predicate.isNotNullish(claim.sessionHeartbeat) &&
                    claim.sessionHeartbeat > cutoff,
              },
            ]),
          ),
      ),
    )
}

const buildListFileClaimsStatement = (
  ctx: ServiceCtx,
  filters: Readonly<{
    agentlessCutoff: number
    cutoff: number
    includeStale: boolean | undefined
    issueId: string | undefined
    path: string | undefined
    projectId: string | undefined
  }>,
): SqlPredicate => {
  const liveExpr = `(CASE
    WHEN issue_file_claims.agent_id IS NULL THEN (issue_file_claims.claimed_at > ?)
    ELSE (agent_sessions.status = 'active' AND agent_sessions.last_heartbeat_at > ?)
  END)`
  const clauses = ['issue_file_claims.workspace_id = ?', 'issue_file_claims.released_at IS NULL']
  const whereParams: unknown[] = [ctx.workspaceId]

  if (Predicate.isNotNullish(filters.issueId) && String.isNonEmpty(filters.issueId)) {
    clauses.push('issue_file_claims.issue_id = ?')
    whereParams.push(filters.issueId)
  }
  if (Predicate.isNotNullish(filters.path) && String.isNonEmpty(filters.path)) {
    clauses.push('issue_file_claims.path = ?')
    whereParams.push(filters.path)
  }
  if (Predicate.isNotNullish(filters.projectId) && String.isNonEmpty(filters.projectId)) {
    clauses.push('issues.project_id = ?')
    whereParams.push(filters.projectId)
  }
  if (filters.includeStale !== true) {
    clauses.push(`${liveExpr} = ?`)
    whereParams.push(filters.agentlessCutoff, filters.cutoff, SQLITE_TRUE)
  }
  const vis = visibleProjectPredicate(ctx, 'issues.project_id')
  if (vis) {
    clauses.push(`(${vis.sql})`)
    whereParams.push(...vis.params)
  }
  return {
    params: [filters.agentlessCutoff, filters.cutoff, ctx.workspaceId, ...whereParams],
    sql: `SELECT
      issue_file_claims.id,
      issue_file_claims.workspace_id AS workspaceId,
      issue_file_claims.issue_id AS issueId,
      issue_file_claims.agent_id AS agentId,
      issue_file_claims.path,
      issue_file_claims.claimed_at AS claimedAt,
      projects.key AS projectKey,
      issues.number AS issueNumber,
      ${liveExpr} AS live
    FROM issue_file_claims
    LEFT JOIN agent_sessions ON issue_file_claims.agent_id = agent_sessions.id
    INNER JOIN issues ON issue_file_claims.issue_id = issues.id AND issues.workspace_id = ?
    INNER JOIN projects ON issues.project_id = projects.id
    WHERE ${clauses.join(' AND ')}
    ORDER BY issue_file_claims.claimed_at ASC`,
  }
}

export const listFileClaimsQuery = function listFileClaimsQuery(
  ctx: ServiceCtx,
  filters: {
    issueId: string | undefined
    path: string | undefined
    includeStale: boolean | undefined
    projectId: string | undefined
  },
): Effect.Effect<{ items: ListedClaim[] }, DataQueryError> {
  const cutoff = agentSessionHeartbeatCutoff()
  const now = currentEpochSeconds()
  const agentlessCutoff = fileClaimAgentlessCutoff(ctx, now)
  return runDynamicD1All<ListedClaimRow>(
    ctx.db,
    'listFileClaimsQuery',
    buildListFileClaimsStatement(ctx, { ...filters, agentlessCutoff, cutoff }),
  ).pipe(
    Effect.map((rows) => ({
      items: rows.map((row) =>
        Object.assign(readFileClaim(row), {
          issueRef: `${row.projectKey}-${row.issueNumber}`,
          live: Boolean(row.live),
        }),
      ),
    })),
  )
}
