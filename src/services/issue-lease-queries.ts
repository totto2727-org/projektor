import { Effect, Predicate, Schema, String } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { ListIssueLeasesSchema } from '#contracts/inputs/issue-leases.ts'
import { agentSessionHeartbeatCutoff } from '#contracts/time.ts'
import { runDynamicD1All } from '#db/reylo.ts'
import type { SqlPredicate } from '#db/reylo.ts'

import { visibleProjectPredicate } from './commands/access.ts'
import { resolveVisibleProject } from './commands/projects.ts'
import type { ServiceCtx } from './commands/types.ts'

const decodeListIssueLeases = Schema.decodeUnknownResult(ListIssueLeasesSchema)

export {
  AGENT_SESSION_HEARTBEAT_TTL_SECONDS as SESSION_TTL_SECONDS,
  agentSessionHeartbeatCutoff as liveCutoff,
} from '#contracts/time.ts'

interface ListedIssueLease {
  id: string
  issueId: string
  issueRef: string
  agentSessionId: string
  agentName: string
  claimedAt: number
  live: boolean
}

interface LeaseQueryRow {
  id: string
  issueId: string
  agentSessionId: string
  agentName: string
  claimedAt: number
  sessionStatus: string
  sessionHeartbeat: number
  projectKey: string
  issueNumber: number
}

const buildListIssueLeasesStatement = (
  ctx: ServiceCtx,
  filters: Readonly<{ agentId?: string; cutoff: number; includeStale?: boolean; issueId?: string; projectId?: string }>,
): SqlPredicate => {
  const clauses = ['issue_leases.workspace_id = ?', 'issue_leases.released_at IS NULL']
  const params: unknown[] = [ctx.workspaceId]

  if (Predicate.isNotNullish(filters.issueId) && String.isNonEmpty(filters.issueId)) {
    clauses.push('issue_leases.issue_id = ?')
    params.push(filters.issueId)
  }
  if (Predicate.isNotNullish(filters.agentId) && String.isNonEmpty(filters.agentId)) {
    clauses.push('issue_leases.agent_session_id = ?')
    params.push(filters.agentId)
  }
  if (Predicate.isNotNullish(filters.projectId) && String.isNonEmpty(filters.projectId)) {
    clauses.push('issues.project_id = ?')
    params.push(filters.projectId)
  }
  if (filters.includeStale !== true) {
    clauses.push("agent_sessions.status = 'active'", 'agent_sessions.last_heartbeat_at > ?')
    params.push(filters.cutoff)
  }
  const vis = visibleProjectPredicate(ctx, 'issues.project_id')
  if (vis) {
    clauses.push(`(${vis.sql})`)
    params.push(...vis.params)
  }
  return {
    params: [ctx.workspaceId, ...params],
    sql: `SELECT
      issue_leases.id,
      issue_leases.issue_id AS issueId,
      issue_leases.agent_session_id AS agentSessionId,
      agent_sessions.name AS agentName,
      issue_leases.claimed_at AS claimedAt,
      agent_sessions.status AS sessionStatus,
      agent_sessions.last_heartbeat_at AS sessionHeartbeat,
      projects.key AS projectKey,
      issues.number AS issueNumber
    FROM issue_leases
    INNER JOIN agent_sessions ON issue_leases.agent_session_id = agent_sessions.id
    INNER JOIN issues ON issue_leases.issue_id = issues.id AND issues.workspace_id = ?
    INNER JOIN projects ON issues.project_id = projects.id
    WHERE ${clauses.join(' AND ')}
    ORDER BY issue_leases.claimed_at ASC`,
  }
}

export const listIssueLeases = Effect.fn('listIssueLeases')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<{ items: ListedIssueLease[] }, unknown, SecureRandom.SecureRandom> {
  const data = yield* decodeEffectWith(decodeListIssueLeases, raw)
  const { issueId, agentId, includeStale } = data
  const projectId =
    Predicate.isNotNullish(data.projectId) && String.isNonEmpty(data.projectId)
      ? yield* resolveVisibleProject(ctx, data.projectId)
      : undefined
  const cutoff = agentSessionHeartbeatCutoff()
  const rows = yield* runDynamicD1All<LeaseQueryRow>(
    ctx.db,
    'listIssueLeases',
    buildListIssueLeasesStatement(ctx, { agentId, cutoff, includeStale, issueId, projectId }),
  )

  const items = rows.map((row) => ({
    agentName: row.agentName,
    agentSessionId: row.agentSessionId,
    claimedAt: row.claimedAt,
    id: row.id,
    issueId: row.issueId,
    issueRef: `${row.projectKey}-${row.issueNumber}`,
    live: row.sessionStatus === 'active' && row.sessionHeartbeat > cutoff,
  }))

  return { items }
})
