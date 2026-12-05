import { and, eq } from 'drizzle-orm'
import type { SQLiteUpdateSetSource } from 'drizzle-orm/sqlite-core'
import { Effect, Iterable, Predicate } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import type { z } from 'zod'

import type { UpdateIssueSchema } from '#contracts/inputs/issues.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { schema } from '#db'
import type { drizzle } from '#db'

import { canWriteProject, effectiveProjectRole, isWorkspaceAdmin } from './access.ts'
import { commandUuid } from './command-uuid.ts'
import { dorColumns } from './definition-of-ready.ts'
import { ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import type { resolveStatus } from './task-statuses.ts'
import type { ServiceCtx } from './types.ts'

const REVIEW_BOUNCE_INCREMENT = 1
export const NO_CHILD_ISSUES = 0

export const issueInWorkspace = function issueInWorkspace(ctx: ServiceCtx, id: string): ReturnType<typeof and> {
  return and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId))
}

export const now = function now(): number {
  return currentEpochSeconds()
}

/*
 * PROJ-870: build (without executing) an activity-log INSERT identical in shape to
 * recordActivity's, so it can be folded into the caller's own ctx.db.batch() instead of
 * being a separate awaited round trip. recordActivity itself is left unchanged for its
 * other (non-batched) callers (wiki_page, project, group).
 */
export const buildActivityInsertStatement = Effect.fn('buildActivityInsertStatement')(function* (
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  opts: Readonly<{
    entityType: 'issue'
    entityId: string
    action: 'created' | 'updated'
    diff?: Record<string, unknown>
    requireExistingIssue?: boolean
  }>,
): Effect.fn.Return<D1PreparedStatement, unknown, SecureRandom.SecureRandom> {
  if (opts.requireExistingIssue === true) {
    return ctx.db
      .prepare(`INSERT INTO activity (id,workspace_id,entity_type,entity_id,actor_id,action,diff,created_at)
      SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM issues WHERE id=? AND workspace_id=?)`)
      .bind(
        yield* commandUuid,
        ctx.workspaceId,
        opts.entityType,
        opts.entityId,
        ctx.userId,
        opts.action,
        // oxlint-disable-next-line unicorn/no-null -- The conditional activity INSERT requires a D1 binding for its optional diff.
        opts.diff ? JSON.stringify(opts.diff) : null,
        now(),
        opts.entityId,
        ctx.workspaceId,
      )
  }
  const query = orm
    .insert(schema.activity)
    .values(
      fieldsInOrder([
        ['id', yield* commandUuid],
        ['workspaceId', ctx.workspaceId],
        ['entityType', opts.entityType],
        ['entityId', opts.entityId],
        ['actorId', ctx.userId],
        ['action', opts.action],
        ['diff', opts.diff],
        ['createdAt', now()],
      ]),
    )
    .toSQL()
  return ctx.db.prepare(query.sql).bind(...query.params)
})

export const requireIssueProjectWrite = async function requireIssueProjectWrite(
  ctx: ServiceCtx,
  projectId: string,
  notFoundMessage: string,
): Promise<void> {
  if (isWorkspaceAdmin(ctx.role)) {
    return
  }
  const role = await effectiveProjectRole(ctx, projectId)
  if (Predicate.isNullish(role)) {
    throw new NotFoundError(notFoundMessage)
  }
  if (!canWriteProject(role)) {
    throw new ForbiddenError('Insufficient permissions')
  }
}

export const isDoneState = function isDoneState(
  category: string | null | undefined,
  key: string | null | undefined,
): boolean {
  return category === 'done' || key === 'done'
}

/*
 * PROJ-921: an issue becomes "ready" when it leaves backlog for an open status —
 * todo/ready, or straight into in_progress (PROJ-252: a fast-tracked issue was ready the
 * moment it was picked up, so its lead time equals its cycle time). Going straight from
 * backlog to done or cancelled in one update is NOT a ready transition: that issue never
 * waited to be worked, and used to get ready_at = done_at, a 0s lead time that dragged
 * the median to zero. Issues created in an open non-backlog status are ready from creation.
 */
export const isOpenPastBacklog = function isOpenPastBacklog(key: string, category: string | null | undefined): boolean {
  if (key === 'backlog' || key === 'cancelled' || category === 'cancelled') {
    return false
  }
  return !isDoneState(category, key)
}

export type UpdateIssueData = z.infer<typeof UpdateIssueSchema>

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
  // PROJ-749: whether the issue's current status is a designated review step.
  statusIsReviewStep: boolean
}

export type SetValues = SQLiteUpdateSetSource<typeof schema.issues>

export const buildSimpleFields = function buildSimpleFields(data: UpdateIssueData): SetValues {
  const setValues: SetValues = {}
  if (Predicate.isNotNullish(data.title)) {
    setValues.title = data.title
  }
  if (Predicate.isNotNullish(data.body)) {
    setValues.body = data.body
    // PROJ-859: keep the stored definition-of-ready result in step with the body.
    const [dorReady, dorMissing] = dorColumns(data.body)
    setValues.dorReady = dorReady
    setValues.dorMissing = dorMissing
  }
  if (Predicate.isNotNullish(data.priority)) {
    setValues.priority = data.priority
  }
  if ('assigneeId' in data) {
    // oxlint-disable-next-line unicorn/no-null -- Drizzle needs SQL NULL to clear this issue column during an update.
    setValues.assigneeId = data.assigneeId ?? null
  }
  if (Predicate.isNotNullish(data.labels)) {
    setValues.labels = data.labels
  }
  if ('parentId' in data) {
    // oxlint-disable-next-line unicorn/no-null -- Drizzle needs SQL NULL to clear this issue column during an update.
    setValues.parentId = data.parentId ?? null
  }
  return setValues
}

/*
 * PROJ-212: stamp completed_at when an issue first enters a done-category
 * status, clear it when it leaves. We keep the original completion time if
 * the issue was already done and is merely re-saved. Done is detected from
 * either the configured status category or the legacy `status` enum, so it
 * works whether or not the workspace uses custom task statuses.
 */
export const buildCompletedAtTransition = function buildCompletedAtTransition(
  existing: ExistingIssue,
  resolvedStatusKey: string,
  newStatusCategory: string | undefined,
): SetValues {
  const wasDone = existing.statusCategory === 'done' || existing.status === 'done'
  const isDone = newStatusCategory === 'done' || resolvedStatusKey === 'done'
  if (isDone && !wasDone) {
    return { completedAt: now() }
  }
  if (!isDone && wasDone) {
    // oxlint-disable-next-line unicorn/no-null -- Drizzle needs SQL NULL to clear this issue column during an update.
    return { completedAt: null }
  }
  return {}
}

/*
 * PROJ-252 flow metrics: stamp ready_at/claimed_at/done_at the first time an issue
 * enters the corresponding state, using the same category-or-legacy-key detection as
 * applyCompletedAtTransition. Unlike completed_at these are write-once — never cleared
 * on re-entry — so lead/cycle time still reflects rework after a reopen. "Ready" isn't
 * its own status_category (backlog and todo share category 'todo'), so it's detected
 * from the legacy `status` key instead: any status other than 'backlog'.
 */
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

export const buildFlowTimestampTransitions = function buildFlowTimestampTransitions(
  existing: ExistingIssue,
  status: Awaited<ReturnType<typeof resolveStatus>>,
): SetValues {
  const setValues: SetValues = {}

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

  return setValues
}

/*
 * PROJ-328 (collaboration-shape metrics): stamp in_review_at the first time an issue
 * enters a review status (write-once, same rule as applyFlowTimestampTransitions), and
 * count a bounce every time it leaves review back to non-review, non-done — the "a human
 * sent it back for more work" signal for the human-interventions metric. "Entering
 * review" is detected the same way the review gate (PROJ-292) detects it: isReviewStatusKey,
 * not status_category (there is no dedicated in_review category).
 *
 * PROJ-334: also reports whether this specific transition is a "gate rejection" —
 * in_review -> in_progress, narrower than reviewBounceCount above (which also counts
 * review -> cancelled as a bounce). The factory-health tile wants the literal rework
 * signal the ticket names ("in_review -> in_progress bounces"), not "left review for any
 * reason", so review -> cancelled (the issue was killed, not sent back for more work)
 * must not count here even though it still increments the aggregate.
 */
export const buildReviewTransitions = function buildReviewTransitions(
  existing: ExistingIssue,
  transition: Readonly<{
    resolvedStatusKey: string
    newStatusCategory: string | undefined
    newIsReviewStep: boolean
    enteringInReview: boolean
    enteringDone: boolean
  }>,
): { setValues: SetValues; isGateRejection: boolean } {
  const { resolvedStatusKey, newStatusCategory, newIsReviewStep, enteringInReview, enteringDone } = transition
  const setValues: SetValues = {}
  if (enteringInReview && !Predicate.isNotNullish(existing.inReviewAt)) {
    setValues.inReviewAt = now()
  }

  const wasInReview = existing.statusIsReviewStep
  const leavingReviewNotDone = wasInReview && !newIsReviewStep && !enteringDone
  if (leavingReviewNotDone) {
    setValues.reviewBounceCount = existing.reviewBounceCount + REVIEW_BOUNCE_INCREMENT
  }

  const isGateRejection =
    leavingReviewNotDone && (newStatusCategory === 'in_progress' || resolvedStatusKey === 'in_progress')
  return fieldsInOrder([
    ['setValues', setValues],
    ['isGateRejection', isGateRejection],
  ])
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

/*
 * Pure classification of what this status change is entering, shared by the gate
 * (what to enforce) and the completion-report stamp (PROJ-293 — stamp/post only on a
 * real transition, not on any update that happens to carry a completionReport).
 *
 * PROJ-749 (supersedes PROJ-292's /review/i key match): a review step is the status's
 * explicit task_statuses.is_review_step flag. Matching the key let any status merely
 * *named* like a review ("contract_review", "legal_review") acquire the completion-report
 * gate and pollute review flow metrics. Migration 0061 backfilled the flag from the old
 * rule, so existing custom review statuses ("code_review", "peer_review") keep the gate.
 */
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

/*
 * PROJ-869: body can be arbitrarily large and is already persisted on the issue row
 * itself and re-indexed into issues_fts on every update — storing it again in `diff`
 * (kept for the activity retention window) is the dominant source of the `activity`
 * table's growth. Record just that body changed, not the text itself; every other field
 * here is a small scalar, so those keep recording the actual (new) value.
 */
export const buildIssueActivityDiff = function buildIssueActivityDiff(data: UpdateIssueData): Record<string, unknown> {
  const diff: Record<string, unknown> = {}
  if (Predicate.isNotNullish(data.title)) {
    diff.title = data.title
  }
  if (Predicate.isNotNullish(data.body)) {
    diff.bodyChanged = true
  }
  if (Predicate.isNotNullish(data.status)) {
    diff.status = data.status
  }
  if (Predicate.isNotNullish(data.priority)) {
    diff.priority = data.priority
  }
  if (Predicate.isNotNullish(data.labels)) {
    diff.labels = data.labels
  }
  Iterable.forEach(['statusId', 'assigneeId', 'parentId', 'typeId'] as const, (key) => {
    if (key in data) {
      // oxlint-disable-next-line unicorn/no-null -- The stored activity diff distinguishes cleared references from omitted fields.
      diff[key] = data[key] ?? null
    }
  })
  if (Predicate.isNotNullish(data.customFields)) {
    diff.customFields = data.customFields
  }
  return diff
}
