import { Effect, Iterable, Predicate } from 'effect'

import { SECONDS_PER_DAY } from '#contracts/time.ts'
import { d1Queries } from '#db/reylo.ts'

import type { DataQueryError } from './errors.ts'
import { MIN_DURATION_SECONDS } from './flow-metrics-distributions.ts'
import type { FlowIssueRow } from './flow-metrics-distributions.ts'
import { fetchWindowCounts } from './flow-metrics-factory.ts'
import fetchHumanCommentCountsSql from './sql/fetch-human-comment-counts.sql'
import fetchLeaseHeldSecondsSql from './sql/fetch-lease-held-seconds.sql'
import selectBugTaskTypeSql from './sql/select-bug-task-type.sql'
import selectFlowIssuesSql from './sql/select-flow-issues.sql'

export interface FlowIssueWindow {
  createdUntil: number
  doneBefore: number | undefined
  inSqlWindow: (issue: FlowIssueRow) => boolean
  projectId: string
  workspaceId: string
}

interface FlowWindowQueryOptions {
  issueWindow: FlowIssueWindow
  projectId: string
  since: number | undefined
  throughputSince: number
  throughputUntil: number
  until: number | undefined
  workspaceId: string
}

interface DoneIssueScope {
  projectId: string
  since: number | undefined
  until: number | undefined
  workspaceId: string
}

export interface BugTypeMarker {
  id: string
}

export const fetchHumanCommentCounts = function fetchHumanCommentCounts(
  db: D1Database,
  scope: DoneIssueScope,
): Effect.Effect<Map<string, number>, DataQueryError> {
  return d1Queries(db)
    .run('fetchHumanCommentCounts', fetchHumanCommentCountsSql, {
      projectId: scope.projectId,
      since: scope.since ?? Number.MIN_SAFE_INTEGER,
      until: scope.until ?? Number.MAX_SAFE_INTEGER,
      workspaceId: scope.workspaceId,
    })
    .pipe(Effect.map((rows) => new Map(rows.map((row) => [row.issueId, row.n]))))
}

export const fetchLeaseHeldSeconds = function fetchLeaseHeldSeconds(
  db: D1Database,
  scope: DoneIssueScope,
): Effect.Effect<Map<string, number>, DataQueryError> {
  return d1Queries(db)
    .run('fetchLeaseHeldSeconds', fetchLeaseHeldSecondsSql, {
      projectId: scope.projectId,
      since: scope.since ?? Number.MIN_SAFE_INTEGER,
      until: scope.until ?? Number.MAX_SAFE_INTEGER,
      workspaceId: scope.workspaceId,
    })
    .pipe(
      Effect.map((rows) => {
        const held = new Map<string, number>()
        Iterable.forEach(rows, (row) => {
          const end = row.releasedAt ?? row.doneAt
          if (Predicate.isNullish(end)) {
            return
          }
          const seconds = Math.max(MIN_DURATION_SECONDS, end - row.claimedAt)
          held.set(row.issueId, (held.get(row.issueId) ?? MIN_DURATION_SECONDS) + seconds)
        })
        return held
      }),
    )
}

export { fetchWindowCounts } from './flow-metrics-factory.ts'

export const createFlowIssueWindow = function createFlowIssueWindow({
  now,
  projectId,
  since,
  until,
  workspaceId,
}: {
  now: number
  projectId: string
  since: number | undefined
  until: number | undefined
  workspaceId: string
}): FlowIssueWindow {
  const createdUntil = until ?? now
  const doneBefore = Predicate.isNullish(since) ? undefined : Math.min(since, since - (since % SECONDS_PER_DAY))
  const inSqlWindow = (issue: FlowIssueRow): boolean =>
    issue.createdAt <= createdUntil &&
    (Predicate.isNullish(doneBefore) || Predicate.isNullish(issue.doneAt) || issue.doneAt >= doneBefore)
  return { createdUntil, doneBefore, inSqlWindow, projectId, workspaceId }
}

export const selectFlowIssues = function selectFlowIssues(
  db: D1Database,
  { createdUntil, doneBefore, projectId, workspaceId }: FlowIssueWindow,
): Effect.Effect<FlowIssueRow[], DataQueryError> {
  return d1Queries(db)
    .run('selectFlowIssues', selectFlowIssuesSql, {
      createdUntil,
      doneBefore: doneBefore ?? Number.MIN_SAFE_INTEGER,
      projectId,
      workspaceId,
    })
    .pipe(
      Effect.map((rows) =>
        rows.map((row) => ({
          claimedAt: row.claimedAt ?? undefined,
          createdAt: row.createdAt,
          doneAt: row.doneAt ?? undefined,
          id: row.id,
          inReviewAt: row.inReviewAt ?? undefined,
          readyAt: row.readyAt ?? undefined,
          reviewBounceCount: row.reviewBounceCount,
          status: row.status,
          typeKey: row.typeKey ?? undefined,
        })),
      ),
    )
}

export const assembleFlowWindowQueries = function assembleFlowWindowQueries(
  db: D1Database,
  {
    issueWindow: { createdUntil, doneBefore },
    projectId,
    since,
    throughputSince,
    throughputUntil,
    until,
    workspaceId,
  }: FlowWindowQueryOptions,
): [
  Effect.Effect<Map<string, number>, DataQueryError>,
  Effect.Effect<Map<string, number>, DataQueryError>,
  Effect.Effect<BugTypeMarker | undefined, DataQueryError>,
  ReturnType<typeof fetchWindowCounts>,
] {
  const doneScope: DoneIssueScope = { projectId, since, until, workspaceId }
  return [
    fetchHumanCommentCounts(db, doneScope),
    fetchLeaseHeldSeconds(db, doneScope),
    d1Queries(db)
      .run('selectBugTaskType', selectBugTaskTypeSql, { workspaceId })
      .pipe(Effect.map((row) => row ?? undefined)),
    fetchWindowCounts(db, {
      createdUntil,
      doneBefore,
      projectId,
      since: throughputSince,
      until: throughputUntil,
      workspaceId,
    }),
  ]
}
