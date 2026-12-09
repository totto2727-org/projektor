import { Array, Effect, Iterable, Option, Predicate } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import type { UpdateIssueSchema } from '#contracts/inputs/issues.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { SQL_NULL, buildUpdateSet, prepareDynamicD1Statement } from '#db/reylo.ts'

import { canWriteProject, effectiveProjectRole, isWorkspaceAdmin } from './access.ts'
import { commandUuid } from './command-uuid.ts'
import { dorColumns } from './definition-of-ready.ts'
import { ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import type { resolveStatus } from './task-statuses.ts'
import type { ServiceCtx } from './types.ts'

const REVIEW_BOUNCE_INCREMENT = 1
export const NO_CHILD_ISSUES = 0

export const now = function now(): number {
  return currentEpochSeconds()
}

export const buildActivityInsertStatement = Effect.fn('buildActivityInsertStatement')(function* (
  ctx: ServiceCtx,
  opts: Readonly<{ entityId: string }> &
    (
      | Readonly<{ action: 'created'; requireExistingIssue: boolean }>
      | Readonly<{ action: 'updated'; diff: Record<string, unknown> }>
    ),
): Effect.fn.Return<D1PreparedStatement, unknown, SecureRandom.SecureRandom> {
  if (opts.action === 'created' && opts.requireExistingIssue) {
    return ctx.db
      .prepare(`INSERT INTO activity (id,workspace_id,entity_type,entity_id,actor_id,action,created_at)
      SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM issues WHERE id=? AND workspace_id=?)`)
      .bind(
        yield* commandUuid,
        ctx.workspaceId,
        'issue',
        opts.entityId,
        ctx.userId,
        opts.action,
        now(),
        opts.entityId,
        ctx.workspaceId,
      )
  }
  return ctx.db
    .prepare(
      'INSERT INTO activity (id, workspace_id, entity_type, entity_id, actor_id, action, diff, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      yield* commandUuid,
      ctx.workspaceId,
      'issue',
      opts.entityId,
      ctx.userId,
      opts.action,
      opts.action === 'updated' ? JSON.stringify(opts.diff) : SQL_NULL,
      now(),
    )
})

export const requireIssueProjectWrite = Effect.fn('requireIssueProjectWrite')(function* (
  ctx: ServiceCtx,
  projectId: string,
  notFoundMessage: string,
): Effect.fn.Return<void, ForbiddenError | NotFoundError> {
  if (isWorkspaceAdmin(ctx.role)) {
    return
  }
  const role = yield* effectiveProjectRole(ctx, projectId)
  if (Predicate.isNullish(role)) {
    yield* Effect.fail(new NotFoundError(notFoundMessage))
    return
  }
  if (!canWriteProject(role)) {
    yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }
})

export const isDoneState = function isDoneState(
  category: string | null | undefined,
  key: string | null | undefined,
): boolean {
  return category === 'done' || key === 'done'
}

export const isOpenPastBacklog = function isOpenPastBacklog(key: string, category: string | null | undefined): boolean {
  if (key === 'backlog' || key === 'cancelled' || category === 'cancelled') {
    return false
  }
  return !isDoneState(category, key)
}

export type UpdateIssueData = typeof UpdateIssueSchema.Type

export type CompletionReport = Readonly<NonNullable<UpdateIssueData['completionReport']>>

export interface ExistingIssue {
  id: string
  parentId: string | null
  typeId: string | null
  title: string
  body: string
  status: string
  statusCategory: string | null
  readyAt: number | null
  claimedAt: number | null
  doneAt: number | null
  completionReportAt: number | null
  inReviewAt: number | null
  reviewBounceCount: number
  statusIsReviewStep: boolean
}

export interface SetValues {
  title?: string
  body?: string
  dorReady?: number
  dorMissing?: string
  priority?: UpdateIssueData['priority']
  assigneeId?: string | null
  labels?: string[]
  parentId?: string | null
  typeId?: string | null
  status?: string
  statusId?: string | null
  statusCategory?: string
  needsAudit?: boolean
  completedAt?: number | null
  readyAt?: number
  claimedAt?: number
  doneAt?: number
  inReviewAt?: number
  reviewBounceCount?: number
  completionReportAt?: number
  updatedAt: number
}

export const buildIssueUpdateStatement = function buildIssueUpdateStatement(
  ctx: ServiceCtx,
  id: string,
  setValues: SetValues,
): D1PreparedStatement {
  const setClause = buildUpdateSet([
    ['title', setValues.title],
    ['body', setValues.body],
    ['dor_ready', setValues.dorReady],
    ['dor_missing', setValues.dorMissing],
    ['priority', setValues.priority],
    ['assignee_id', setValues.assigneeId],
    ['labels', Predicate.isNotNullish(setValues.labels) ? JSON.stringify(setValues.labels) : undefined],
    ['parent_id', setValues.parentId],
    ['type_id', setValues.typeId],
    ['status', setValues.status],
    ['status_id', setValues.statusId],
    ['status_category', setValues.statusCategory],
    ['needs_audit', Predicate.isNotNullish(setValues.needsAudit) ? Number(setValues.needsAudit) : undefined],
    ['completed_at', setValues.completedAt],
    ['ready_at', setValues.readyAt],
    ['claimed_at', setValues.claimedAt],
    ['done_at', setValues.doneAt],
    ['in_review_at', setValues.inReviewAt],
    ['review_bounce_count', setValues.reviewBounceCount],
    ['completion_report_at', setValues.completionReportAt],
    ['updated_at', setValues.updatedAt],
  ])
  if (!setClause) {
    return ctx.db
      .prepare('UPDATE issues SET updated_at = ? WHERE id = ? AND workspace_id = ?')
      .bind(setValues.updatedAt, id, ctx.workspaceId)
  }
  return prepareDynamicD1Statement(ctx.db, {
    params: [...setClause.params, id, ctx.workspaceId],
    sql: `UPDATE issues SET ${setClause.sql} WHERE id = ? AND workspace_id = ?`,
  })
}

export const applySimpleFields = function applySimpleFields(setValues: SetValues, data: UpdateIssueData): void {
  if (Predicate.isNotNullish(data.title)) {
    setValues.title = data.title
  }
  if (Predicate.isNotNullish(data.body)) {
    setValues.body = data.body
    const [dorReady, dorMissing] = dorColumns(data.body)
    setValues.dorReady = dorReady
    setValues.dorMissing = dorMissing
  }
  if (Predicate.isNotNullish(data.priority)) {
    setValues.priority = data.priority
  }
  if (data.clear?.includes('assigneeId') === true) {
    setValues.assigneeId = SQL_NULL
  } else if (Predicate.isNotNullish(data.assigneeId)) {
    setValues.assigneeId = data.assigneeId
  }
  if (Predicate.isNotNullish(data.labels)) {
    setValues.labels = [...data.labels]
  }
  if (data.clear?.includes('parentId') === true) {
    setValues.parentId = SQL_NULL
  } else if (Predicate.isNotNullish(data.parentId)) {
    setValues.parentId = data.parentId
  }
}

export const applyCompletedAtTransition = function applyCompletedAtTransition(
  setValues: SetValues,
  existing: ExistingIssue,
  status: Awaited<ReturnType<typeof resolveStatus>>,
): void {
  const wasDone = isDoneState(existing.statusCategory, existing.status)
  const isDone = isDoneState(status.category, status.key)
  if (isDone && !wasDone) {
    setValues.completedAt = now()
  } else if (!isDone && wasDone) {
    setValues.completedAt = SQL_NULL
  }
}

const isClaimedState = function isClaimedState(
  category: string | null | undefined,
  key: string | null | undefined,
  isReviewStep: boolean,
): boolean {
  return category === 'in_progress' || key === 'in_progress' || isReviewStep
}

export const isCancelledState = function isCancelledState(
  category: string | null | undefined,
  key: string | null | undefined,
): boolean {
  return category === 'cancelled' || key === 'cancelled'
}

export const applyFlowTimestampTransitions = function applyFlowTimestampTransitions(
  setValues: SetValues,
  existing: ExistingIssue,
  status: Awaited<ReturnType<typeof resolveStatus>>,
): void {
  if (!Predicate.isNotNullish(existing.readyAt) && isOpenPastBacklog(status.key, status.category)) {
    setValues.readyAt = now()
  }

  const wasClaimed = isClaimedState(existing.statusCategory, existing.status, existing.statusIsReviewStep)
  const isClaimed = isClaimedState(status.category, status.key, status.isReviewStep)
  if (isClaimed && !wasClaimed && !Predicate.isNotNullish(existing.claimedAt)) {
    setValues.claimedAt = now()
  }

  const wasDone = isDoneState(existing.statusCategory, existing.status)
  const isDone = isDoneState(status.category, status.key)
  if (isDone && !wasDone && !Predicate.isNotNullish(existing.doneAt)) {
    setValues.doneAt = now()
  }
}

export const applyReviewTransitions = function applyReviewTransitions(
  setValues: SetValues,
  existing: ExistingIssue,
  transition: Readonly<{
    resolvedStatusKey: string
    newStatusCategory: string | undefined
    newIsReviewStep: boolean
    enteringInReview: boolean
    enteringDone: boolean
  }>,
): boolean {
  const { resolvedStatusKey, newStatusCategory, newIsReviewStep, enteringInReview, enteringDone } = transition
  if (enteringInReview && !Predicate.isNotNullish(existing.inReviewAt)) {
    setValues.inReviewAt = now()
  }

  const wasInReview = existing.statusIsReviewStep
  const leavingReviewNotDone = wasInReview && !newIsReviewStep && !enteringDone
  if (leavingReviewNotDone) {
    setValues.reviewBounceCount = existing.reviewBounceCount + REVIEW_BOUNCE_INCREMENT
  }

  return leavingReviewNotDone && (newStatusCategory === 'in_progress' || resolvedStatusKey === 'in_progress')
}

export const assertCompletionReportPresent = function assertCompletionReportPresent(data: UpdateIssueData): void {
  if (!data.completionReport) {
    throw new ValidationError(
      validationIssues([], {
        completionReport: ['summary and verification are required for an agent to enter review (PROJ-254)'],
      }),
    )
  }
}

export const classifyStatusTransition = function classifyStatusTransition(
  existing: ExistingIssue,
  status: Awaited<ReturnType<typeof resolveStatus>>,
): { enteringInReview: boolean; enteringDone: boolean } {
  const wasInReview = existing.statusIsReviewStep
  const enteringInReview = status.isReviewStep && !wasInReview

  const wasDone = existing.statusCategory === 'done' || existing.status === 'done'
  const enteringDone = (status.category === 'done' || status.key === 'done') && !wasDone
  return fieldsInOrder([
    ['enteringInReview', enteringInReview],
    ['enteringDone', enteringDone],
  ])
}

export const buildIssueActivityDiff = function buildIssueActivityDiff(
  data: UpdateIssueData,
): Option.Option<Record<string, unknown>> {
  const entries: [string, unknown][] = []
  if (Predicate.isNotNullish(data.title)) {
    entries.push(['title', data.title])
  }
  if (Predicate.isNotNullish(data.body)) {
    entries.push(['bodyChanged', true])
  }
  if (Predicate.isNotNullish(data.status)) {
    entries.push(['status', data.status])
  }
  if (Predicate.isNotNullish(data.priority)) {
    entries.push(['priority', data.priority])
  }
  if (Predicate.isNotNullish(data.labels)) {
    entries.push(['labels', data.labels])
  }
  Iterable.forEach(['statusId', 'assigneeId', 'parentId', 'typeId'] as const, (key) => {
    if (Predicate.isNotNullish(data[key])) {
      entries.push([key, data[key]])
    }
  })
  if (Predicate.isNotNullish(data.customFields) && Array.isArrayNonEmpty(Object.keys(data.customFields))) {
    entries.push(['customFields', data.customFields])
  }
  if (Predicate.isNotNullish(data.clear)) {
    entries.push(['clear', data.clear])
  }
  return Array.isArrayNonEmpty(entries) ? Option.some(Object.fromEntries(entries)) : Option.none()
}
