import type { Effect } from 'effect'

import { d1Queries } from '#db/reylo.ts'

import type { DataQueryError } from './errors.ts'
import readHeatmapClaimsSql from './sql/read-heatmap-claims.sql'
import readHeatmapConflictsSql from './sql/read-heatmap-conflicts.sql'

export interface HeatmapQueryScope {
  projectId: string
  windowSince: number
  windowUntil: number
  workspaceId: string
}

export interface HeatmapClaimRow {
  path: string
  issueId: string
}

export interface HeatmapConflictRow {
  path: string
  rejectedIssueId: string
}

/*
 * PROJ-338: same window predicate as claims mode, but over claim_conflicts —
 * occurredAt within [since, until], joined to issues (via rejectedIssueId) to scope
 * by project.
 */
export const readHeatmapConflicts = function readHeatmapConflicts(
  db: D1Database,
  scope: HeatmapQueryScope,
): Effect.Effect<HeatmapConflictRow[], DataQueryError> {
  return d1Queries(db).run('readHeatmapConflicts', readHeatmapConflictsSql, scope)
}

/*
 * PROJ-332: window predicate matches the rest of flow-metrics — claimedAt within
 * [since, until], not claim overlap. issue_file_claims has no project column, so join
 * issues to scope by project.
 */
export const readHeatmapClaims = function readHeatmapClaims(
  db: D1Database,
  scope: HeatmapQueryScope,
): Effect.Effect<HeatmapClaimRow[], DataQueryError> {
  return d1Queries(db).run('readHeatmapClaims', readHeatmapClaimsSql, scope)
}
