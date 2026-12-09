import { and, eq, sql } from 'drizzle-orm'
import { Array, Effect, Option, Predicate, Schema } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { IssueCommentText } from '#contracts/free-text.ts'
import { decodeStrictEffectWith } from '#contracts/inputs/common.ts'
import { UpdateIssueSchema } from '#contracts/inputs/issues.ts'
import { MAX_ISSUE_COMMENT_LENGTH } from '#contracts/issue-limits.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { SQLITE_TRUE, drizzle, schema } from '#db'

import { requireWorkspaceMember } from './access.ts'
import { assertAgentSessionAccess } from './agent-identity.ts'
import * as cache from './cache.ts'
import { commandUuid } from './command-uuid.ts'
import { buildAddCommentInsertStatement } from './comments.ts'
import { buildCustomFieldUpsertStatements, validateCustomFields } from './custom-fields.ts'
import { NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { isExternallyVerifiableEvidence } from './evidence-classification.ts'
import { buildReleaseClaimsForClosedIssueStatement } from './file-claims.ts'
import { resolveTypeId, validateParent } from './issue-creation.ts'
import {
  buildReleaseLeaseForClosedIssueStatement,
  buildTouchAgentHeartbeatIfLiveStatement,
  isLiveAgentSessionId,
  issueEverHadAgentLease,
  issueHasLiveAgentLease,
} from './issue-leases.ts'
import { resolveIssueReference } from './issue-lookup.ts'
import type { CompletionReport, ExistingIssue, SetValues, UpdateIssueData } from './issue-write-context.ts'
import {
  NO_CHILD_ISSUES,
  applyCompletedAtTransition,
  applyFlowTimestampTransitions,
  applyReviewTransitions,
  applySimpleFields,
  assertCompletionReportPresent,
  buildActivityInsertStatement,
  buildIssueActivityDiff,
  classifyStatusTransition,
  isCancelledState,
  isDoneState,
  issueInWorkspace,
  now,
  requireIssueProjectWrite,
} from './issue-write-context.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import { buildCloseIssueReviewTargetsStatement } from './review-targets.ts'
import { prepareQuery } from './sql.ts'
import { resolveStatus } from './task-statuses.ts'
import type { ServiceCtx } from './types.ts'

interface IssueChange {
  data: UpdateIssueData
  existing: ExistingIssue
}

const changesStatus = (data: UpdateIssueData): boolean =>
  Predicate.isNotNullish(data.status) ||
  Predicate.isNotNullish(data.statusId) ||
  data.clear?.includes('statusId') === true

/*
 * PROJ-254/287/289/292, relaxed by PROJ-375: entering review while an agent holds a
 * live lease requires a completion report; the done-report requirement applies only
 * to issues an agent has actually worked, so ordinary human closes (duplicates,
 * won't-fix, chores) aren't blocked. PROJ-375 removed the old hard block on an agent
 * (live lease) transitioning to done — agents can close freely now; see
 * computeNeedsAudit below for the audit-after-the-fact replacement.
 */
const assertReviewGate = async function assertReviewGate(
  ctx: ServiceCtx,
  { data, existing }: IssueChange,
  transition: Readonly<{ enteringInReview: boolean; enteringDone: boolean }>,
): Promise<void> {
  const { enteringInReview, enteringDone } = transition
  if (!enteringInReview && !enteringDone) {
    return
  }

  if (enteringInReview) {
    const hasLiveAgentLease = await issueHasLiveAgentLease(ctx, existing.id)
    if (hasLiveAgentLease) {
      assertCompletionReportPresent(data)
    }
  }

  if (enteringDone) {
    const everAgentWorked = await issueEverHadAgentLease(ctx, existing.id)
    if (everAgentWorked && !Predicate.isNotNullish(existing.completionReportAt) && !data.completionReport) {
      throw new ValidationError(
        validationIssues([
          'A completion report is required before an agent-worked issue can be marked done (PROJ-254)',
        ]),
      )
    }
  }
}

/*
 * PROJ-375: audit-after-the-fact replacement for the removed done-gate block. Only
 * flags a call that's actually agent-initiated — `isLiveAgentSessionId` checks the
 * session is real and live, not just a self-declared string, so a caller can't get
 * flagged/unflagged by lease state (the bug that started this ticket: an agent that
 * released its lease before closing slipped the old gate unintentionally). A caller
 * can still dodge the flag by omitting agentSessionId entirely — accepted limitation,
 * see the module doc on evidence-classification.ts.
 */
const computeNeedsAudit = async function computeNeedsAudit(ctx: ServiceCtx, data: UpdateIssueData): Promise<boolean> {
  if (!isNonEmptyText(data.agentSessionId)) {
    return false
  }
  if (!(await isLiveAgentSessionId(ctx, data.agentSessionId))) {
    return false
  }
  if (!data.completionReport) {
    return true
  }
  return !isExternallyVerifiableEvidence(data.completionReport.verification)
}

const applyStatusFields = Effect.fn('applyStatusFields')(function* (
  ctx: ServiceCtx,
  { data, existing }: IssueChange,
  setValues: SetValues,
): Effect.fn.Return<
  Option.Option<{
    reviewOrDoneTransition: boolean
    gateRejectionStatement: D1PreparedStatement | undefined
    /*
     * PROJ-928: resolved to done/cancelled by category OR legacy key — a workspace with
     * no custom task_statuses row backing this key has no category (see
     * resolveStatus), so status_category alone would miss the legacy-key case.
     */
    closing: boolean
  }>,
  unknown,
  SecureRandom.SecureRandom
> {
  if (!changesStatus(data)) {
    return Option.none()
  }

  /*
   * PROJ-870: resolveStatus returns the category from the same row lookup that resolves
   * the status id/key, replacing the separate fetchStatusCategory re-query of that id and
   * the COALESCE((SELECT category ...)) subquery that used to sit in the UPDATE.
   */
  const resolved = yield* Effect.promise(async () =>
    resolveStatus(ctx, {
      statusId: data.statusId,
      legacyStatus: data.status,
      legacyOnly: data.clear?.includes('statusId'),
    }),
  )
  const { id: resolvedStatusId, key: resolvedStatusKey } = resolved
  const newStatusCategory = resolved.category

  const newIsReviewStep = resolved.isReviewStep
  const transition = classifyStatusTransition(existing, resolved)
  yield* Effect.promise(async () => assertReviewGate(ctx, { data, existing }, transition))

  // Workspace status keys can extend the legacy enum on the issues column.
  setValues.status = sql`${resolvedStatusKey}`
  setValues.statusId = resolvedStatusId ?? sql`NULL`
  setValues.statusCategory = newStatusCategory ?? ''
  if (transition.enteringDone) {
    setValues.needsAudit = yield* Effect.promise(async () => computeNeedsAudit(ctx, data))
  }

  applyCompletedAtTransition(setValues, existing, resolved)
  applyFlowTimestampTransitions(setValues, existing, resolved)
  const isGateRejection = applyReviewTransitions(setValues, existing, {
    resolvedStatusKey,
    newStatusCategory,
    newIsReviewStep,
    enteringInReview: transition.enteringInReview,
    enteringDone: transition.enteringDone,
  })
  /*
   * PROJ-334/PROJ-870: recorded as its own event, built here but not executed — folded
   * into the caller's single ctx.db.batch() alongside the issue UPDATE. Batching it
   * (rather than the pre-PROJ-870 stray extra await) is strictly safer than before: the
   * batch is one atomic transaction, so the rejection row and the status change can no
   * longer disagree (either both land or neither does), whereas the old comment's "a
   * stray extra row on a later failure is harmless" was tolerating exactly the gap this
   * closes.
   */
  const gateRejectionStatement = isGateRejection
    ? ctx.db
        .prepare('INSERT INTO issue_gate_rejections (id, workspace_id, issue_id, occurred_at) VALUES (?, ?, ?, ?)')
        .bind(yield* commandUuid, ctx.workspaceId, existing.id, now())
    : undefined

  return Option.some({
    reviewOrDoneTransition: transition.enteringInReview || transition.enteringDone,
    gateRejectionStatement,
    closing:
      isDoneState(newStatusCategory, resolvedStatusKey) || isCancelledState(newStatusCategory, resolvedStatusKey),
  })
})

const formatCompletionReportComment = function formatCompletionReportComment(report: CompletionReport): string {
  const lines = [
    '**Completion report**',
    '',
    `**Summary:** ${report.summary}`,
    '',
    `**Verification:** ${report.verification}`,
  ]
  if (isNonEmptyText(report.prLink)) {
    lines.push('', `**PR:** ${report.prLink}`)
  }
  return lines.join('\n')
}

/*
 * The completion report is posted as a comment, so the formatted body has to satisfy the
 * comment body limit. addComment used to enforce that (after the issue UPDATE had already
 * been written); the batched insert doesn't re-validate, so check it here, before the
 * batch, and fail the whole update with a 400 instead of storing an oversize comment.
 */
const validCommentBody = Schema.is(IssueCommentText)

const completionReportCommentBody = function completionReportCommentBody(report: CompletionReport): string {
  const body = formatCompletionReportComment(report)
  if (!validCommentBody(body)) {
    throw new ValidationError(
      validationIssues([], {
        completionReport: [
          `Completion report is too long: it is posted as a comment, which is limited to ${MAX_ISSUE_COMMENT_LENGTH} characters`,
        ],
      }),
    )
  }
  return body
}

/*
 * PROJ-571: changing an epic's type away from Epic silently orphans its children
 * from the epic UI/rollups (parentId is untouched, but nothing surfaces the epic
 * view for them anymore). Block it at the service layer so REST and MCP both get
 * the guard, rather than only a frontend confirm dialog.
 */
const assertNotDemotingEpicWithChildren = async function assertNotDemotingEpicWithChildren(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  { existing, newTypeId }: { existing: ExistingIssue; newTypeId: string | undefined },
): Promise<void> {
  if (!isNonEmptyText(existing.typeId) || existing.typeId === newTypeId) {
    return
  }

  const currentType = await orm
    .select({ key: schema.taskTypes.key })
    .from(schema.taskTypes)
    .where(and(eq(schema.taskTypes.id, existing.typeId), eq(schema.taskTypes.workspaceId, ctx.workspaceId)))
    .get()
  if (currentType?.key !== 'epic') {
    return
  }

  const childCount = await orm.$count(
    schema.issues,
    and(eq(schema.issues.parentId, existing.id), eq(schema.issues.workspaceId, ctx.workspaceId)),
  )
  if (childCount > NO_CHILD_ISSUES) {
    throw new ValidationError(
      validationIssues(['Cannot change type: this epic still has child issues — move or remove them first']),
    )
  }
}

const buildUpdateSetValues = Effect.fn('buildUpdateSetValues')(function* (
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  { data, existing }: IssueChange,
): Effect.fn.Return<
  {
    setValues: SetValues
    recordCompletionReport: boolean
    gateRejectionStatement: D1PreparedStatement | undefined
    closing: boolean
  },
  unknown,
  SecureRandom.SecureRandom
> {
  const setValues: SetValues = { updatedAt: now() }
  applySimpleFields(setValues, data)
  const statusFields = Option.getOrUndefined(yield* applyStatusFields(ctx, { data, existing }, setValues))
  const { typeId } = data
  if (data.clear?.includes('typeId') === true) {
    yield* Effect.promise(async () => assertNotDemotingEpicWithChildren(ctx, orm, { existing, newTypeId: undefined }))
    setValues.typeId = sql`NULL`
  } else if (isNonEmptyText(typeId)) {
    const resolvedTypeId = yield* Effect.promise(async () => resolveTypeId(ctx, typeId))
    yield* Effect.promise(async () =>
      assertNotDemotingEpicWithChildren(ctx, orm, { existing, newTypeId: resolvedTypeId }),
    )
    setValues.typeId = resolvedTypeId
  }
  /*
   * PROJ-293: only stamp/post the report when the issue actually transitions into
   * review or done — a title-only update carrying a completionReport must not
   * pre-stamp completion_report_at (which would later satisfy the human-done gate).
   */
  const recordCompletionReport =
    Predicate.isNotNullish(data.completionReport) && statusFields?.reviewOrDoneTransition === true
  if (recordCompletionReport) {
    setValues.completionReportAt = now()
  }
  return fieldsInOrder([
    ['setValues', setValues],
    ['recordCompletionReport', recordCompletionReport],
    ['gateRejectionStatement', statusFields?.gateRejectionStatement],
    ['closing', statusFields?.closing ?? false],
  ])
})

/*
 * PROJ-870: build (without executing) the FTS delete+insert pair using title/body already
 * known from the caller (either the new value being written, or the existing row's value
 * fetched alongside `existing` at the top of updateIssue) — no re-SELECT of the row that
 * was just written, unlike the pre-PROJ-870 version.
 */
const buildFtsReindexStatements = function buildFtsReindexStatements(
  ctx: ServiceCtx,
  existing: ExistingIssue,
  data: UpdateIssueData,
): D1PreparedStatement[] {
  return [
    ctx.db.prepare('DELETE FROM issues_fts WHERE issue_id = ? AND workspace_id = ?').bind(existing.id, ctx.workspaceId),
    ctx.db
      .prepare('INSERT INTO issues_fts (issue_id, workspace_id, title, body) VALUES (?, ?, ?, ?)')
      .bind(existing.id, ctx.workspaceId, data.title ?? existing.title, data.body ?? existing.body),
  ]
}

const invalidateUpdateCaches = async function invalidateUpdateCaches(
  ctx: ServiceCtx,
  data: UpdateIssueData,
  existing: ExistingIssue,
): Promise<void> {
  await cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${existing.id}`)

  // Invalidate the old parent's rollup cache
  if (isNonEmptyText(existing.parentId)) {
    await cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${existing.parentId}`)
  }
  // If parentId is being changed to a new parent, also invalidate that one
  if (isNonEmptyText(data.parentId) && data.parentId !== existing.parentId) {
    await cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${data.parentId}`)
  }
}

const decodeUpdateIssue = Schema.decodeUnknownResult(UpdateIssueSchema, { onExcessProperty: 'error' })

const parseIssueUpdate = Effect.fn('parseIssueUpdate')(function* (
  ctx: ServiceCtx,
  id: string,
  raw: unknown,
): Effect.fn.Return<UpdateIssueData, unknown> {
  const parsed = yield* decodeStrictEffectWith(decodeUpdateIssue, raw)
  const data = isNonEmptyText(parsed.parentId)
    ? { ...parsed, parentId: yield* resolveIssueReference(ctx, parsed.parentId, 'Issue not found') }
    : parsed

  const { parentId } = data
  if (isNonEmptyText(parentId)) {
    yield* Effect.promise(validateParent.bind(undefined, ctx, parentId, id))
  }
  return data
})

const loadIssueForUpdate = async function loadIssueForUpdate(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  id: string,
): Promise<ExistingIssue & { projectId: string }> {
  const existingRow = await orm
    .select(
      fieldsInOrder([
        ['id', schema.issues.id],
        ['projectId', schema.issues.projectId],
        ['parentId', schema.issues.parentId],
        ['typeId', schema.issues.typeId],
        ['title', schema.issues.title],
        ['body', schema.issues.body],
        ['status', schema.issues.status],
        ['statusCategory', schema.issues.statusCategory],
        ['readyAt', schema.issues.readyAt],
        ['claimedAt', schema.issues.claimedAt],
        ['doneAt', schema.issues.doneAt],
        ['completionReportAt', schema.issues.completionReportAt],
        ['inReviewAt', schema.issues.inReviewAt],
        ['reviewBounceCount', schema.issues.reviewBounceCount],
        ['statusReviewFlag', schema.taskStatuses.isReviewStep],
      ]),
    )
    .from(schema.issues)
    .leftJoin(
      schema.taskStatuses,
      and(eq(schema.taskStatuses.id, schema.issues.statusId), eq(schema.taskStatuses.workspaceId, ctx.workspaceId)),
    )
    .where(issueInWorkspace(ctx, id))
    .get()
  if (!existingRow) {
    throw new NotFoundError('Issue not found')
  }
  // PROJ-749: a status row's flag decides; without one only the built-in "in_review" counts.
  const { statusReviewFlag, ...existingFields } = existingRow
  return {
    ...existingFields,
    statusIsReviewStep: Predicate.isNotNullish(statusReviewFlag)
      ? statusReviewFlag === SQLITE_TRUE
      : existingRow.status === 'in_review',
  }
}

const authorizeIssueUpdate = async function authorizeIssueUpdate(
  ctx: ServiceCtx,
  projectId: string,
  data: UpdateIssueData,
): Promise<void> {
  await requireIssueProjectWrite(ctx, projectId, 'Issue not found')

  if (isNonEmptyText(data.agentSessionId)) {
    await assertAgentSessionAccess(ctx, data.agentSessionId)
  }

  /*
   * PROJ-785: a new assignee must be a member of this workspace.
   */
  if (isNonEmptyText(data.assigneeId)) {
    await requireWorkspaceMember(ctx, data.assigneeId)
  }
}

// An authorized, live session can refresh its heartbeat without modifying the issue.
const issueHeartbeat = Effect.fn('issueHeartbeat')(function* (
  ctx: ServiceCtx,
  agentSessionId: string | undefined,
): Effect.fn.Return<Option.Option<D1PreparedStatement>> {
  if (
    isNonEmptyText(agentSessionId) &&
    (yield* Effect.promise(isLiveAgentSessionId.bind(undefined, ctx, agentSessionId)))
  ) {
    return Option.some(buildTouchAgentHeartbeatIfLiveStatement(ctx, agentSessionId))
  }
  return Option.none()
})

const buildIssueUpdateStatements = Effect.fn('buildIssueUpdateStatements')(function* (
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  { id, data, existing, diff }: IssueChange & { id: string; diff: Record<string, unknown> },
): Effect.fn.Return<
  { statements: D1PreparedStatement[]; commentId: string; recordCompletionReport: boolean },
  unknown,
  SecureRandom.SecureRandom
> {
  const { setValues, recordCompletionReport, gateRejectionStatement, closing } = yield* buildUpdateSetValues(ctx, orm, {
    data,
    existing,
  })

  /*
   * PROJ-870: validate custom fields before assembling their batch statements.
   */
  const cfWrites =
    data.customFields && Array.isArrayNonEmpty(Object.keys(data.customFields))
      ? yield* Effect.promise(validateCustomFields.bind(undefined, ctx.db, ctx.workspaceId, data.customFields))
      : []

  const commentId = yield* commandUuid
  const commentNow = now()

  const updateStatement = prepareQuery(
    ctx.db,
    orm.update(schema.issues).set(setValues).where(issueInWorkspace(ctx, id)).toSQL(),
  )

  const statements: D1PreparedStatement[] = [updateStatement]

  if (Predicate.isNotNullish(data.title) || Predicate.isNotNullish(data.body)) {
    statements.push(...buildFtsReindexStatements(ctx, existing, data))
  }

  statements.push(...buildCustomFieldUpsertStatements(ctx.db, id, cfWrites))

  if (recordCompletionReport && data.completionReport) {
    statements.push(
      yield* buildAddCommentInsertStatement(ctx, {
        id: commentId,
        issueId: id,
        body: completionReportCommentBody(data.completionReport),
        now: commentNow,
      }),
    )
  }

  if (gateRejectionStatement) {
    statements.push(gateRejectionStatement)
  }

  statements.push(
    yield* buildActivityInsertStatement(ctx, orm, {
      action: 'updated',
      diff,
      entityId: id,
    }),
  )

  /*
   * PROJ-928: an issue moving to done/cancelled releases its lease and file claims so
   * they don't keep blocking the fleet after the work they were guarding is over — folded
   * into this same batch (PROJ-870 convention) rather than a separate round trip. `closing`
   * is only computed when this update actually carries a status/statusId change (see
   * applyStatusFields' early return), so a title-only save of an already-closed issue
   * never reaches here; re-saving status=done again is a harmless no-op release.
   */
  if (closing) {
    statements.push(
      buildReleaseLeaseForClosedIssueStatement(ctx, id),
      buildReleaseClaimsForClosedIssueStatement(ctx, id),
      buildCloseIssueReviewTargetsStatement(ctx, { issueId: id }),
    )
  }

  /*
   * PROJ-929: a call that carries a live agentSessionId implicitly refreshes that
   * session's heartbeat, same as claim_issue/claim_files/post_message. Folded into this
   * same batch (PROJ-870 convention) rather than a separate round trip; the statement's
   * own WHERE guard (status='active' AND heartbeat > cutoff) makes it a no-op if the
   * session went stale between this check and the batch executing.
   */
  const heartbeat = yield* issueHeartbeat(ctx, data.agentSessionId)
  if (Option.isSome(heartbeat)) {
    statements.push(heartbeat.value)
  }

  return { statements, commentId, recordCompletionReport }
})

export const updateIssue = Effect.fn('updateIssue')(function* (
  ctx: ServiceCtx,
  rawId: string,
  raw: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown, SecureRandom.SecureRandom> {
  const id = yield* resolveIssueReference(ctx, rawId, 'Issue not found')
  const data = yield* parseIssueUpdate(ctx, id, raw)
  const orm = drizzle(ctx.db, { schema })

  const existing = yield* Effect.promise(async () => loadIssueForUpdate(ctx, orm, id))
  yield* Effect.promise(async () => authorizeIssueUpdate(ctx, existing.projectId, data))

  const diff = buildIssueActivityDiff(data)
  if (Option.isNone(diff)) {
    const heartbeat = yield* issueHeartbeat(ctx, data.agentSessionId)
    if (Option.isSome(heartbeat)) {
      yield* Effect.promise(async () => ctx.db.batch([heartbeat.value]))
    }
    return { ok: true }
  }

  const { statements, commentId, recordCompletionReport } = yield* buildIssueUpdateStatements(ctx, orm, {
    id,
    data,
    existing,
    diff: diff.value,
  })

  yield* Effect.promise(async () => ctx.db.batch(statements))

  if (recordCompletionReport && data.completionReport) {
    yield* Effect.promise(async () =>
      broadcastWorkspaceEvent(ctx, {
        type: 'comment.created',
        projectId: existing.projectId,
        data: { id: commentId, issueId: id, authorId: ctx.userId },
      }),
    )
  }

  yield* Effect.promise(async () => invalidateUpdateCaches(ctx, data, existing))

  yield* Effect.promise(async () =>
    broadcastWorkspaceEvent(ctx, {
      type: changesStatus(data) ? 'issue.status_changed' : 'issue.updated',
      projectId: existing.projectId,
      data: { id, updates: data },
    }),
  )

  return { ok: true }
}, Effect.uninterruptible)
