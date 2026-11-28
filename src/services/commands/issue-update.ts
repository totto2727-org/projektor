import { and, eq, sql } from 'drizzle-orm'
import { Array, Iterable, Option, Predicate } from 'effect'
import { z } from 'zod'

import { AddCommentSchema } from '#contracts/inputs/comments.ts'
import { UpdateIssueSchema } from '#contracts/inputs/issues.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { SQLITE_TRUE, drizzle, schema } from '#db'

import { requireWorkspaceMember } from './access.ts'
import { assertAgentSessionAccess } from './agent-identity.ts'
import * as cache from './cache.ts'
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
import { resolveIssueIdParam } from './issue-lookup.ts'
import type { CompletionReport, ExistingIssue, SetValues, UpdateIssueData } from './issue-write-context.ts'
import {
  NO_CHILD_ISSUES,
  assertCompletionReportPresent,
  buildActivityInsertStatement,
  buildCompletedAtTransition,
  buildFlowTimestampTransitions,
  buildReviewTransitions,
  buildSimpleFields,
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
        validationIssues(
          ['A completion report is required before an agent-worked issue can be marked done (PROJ-254)'],
          {},
        ),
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

const applyStatusFields = async function applyStatusFields(
  ctx: ServiceCtx,
  data: UpdateIssueData,
  existing: ExistingIssue,
): Promise<{
  setValues: SetValues
  reviewOrDoneTransition: boolean
  gateRejectionStatement: D1PreparedStatement | undefined
  /*
   * PROJ-928: resolved to done/cancelled by category OR legacy key — a workspace with
   * no custom task_statuses row backing this key has no category (see
   * resolveStatus), so status_category alone would miss the legacy-key case.
   */
  closing: boolean
}> {
  if (Predicate.isNullish(data.status) && !('statusId' in data)) {
    return fieldsInOrder([
      ['setValues', {}],
      ['reviewOrDoneTransition', false],
      ['gateRejectionStatement', undefined],
      ['closing', false],
    ])
  }

  /*
   * PROJ-870: resolveStatus returns the category from the same row lookup that resolves
   * the status id/key, replacing the separate fetchStatusCategory re-query of that id and
   * the COALESCE((SELECT category ...)) subquery that used to sit in the UPDATE.
   */
  const resolved = await resolveStatus(ctx, 'statusId' in data ? data.statusId : undefined, data.status)
  const { id: resolvedStatusId, key: resolvedStatusKey } = resolved
  const newStatusCategory = resolved.category

  const newIsReviewStep = resolved.isReviewStep
  const transition = classifyStatusTransition(existing, resolved)
  await assertReviewGate(ctx, { data, existing }, transition)

  const setValues: SetValues = {
    // Workspace status keys can extend the legacy enum on the issues column.
    status: sql`${resolvedStatusKey}`,
    statusId: resolvedStatusId,
    statusCategory: resolved.category ?? '',
  }
  if (transition.enteringDone) {
    setValues.needsAudit = await computeNeedsAudit(ctx, data)
  }

  Object.assign(setValues, buildCompletedAtTransition(existing, resolvedStatusKey, newStatusCategory))
  Object.assign(setValues, buildFlowTimestampTransitions(existing, resolved))
  const { setValues: reviewSetValues, isGateRejection } = buildReviewTransitions(existing, {
    resolvedStatusKey,
    newStatusCategory,
    newIsReviewStep,
    enteringInReview: transition.enteringInReview,
    enteringDone: transition.enteringDone,
  })
  Object.assign(setValues, reviewSetValues)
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
        .bind(crypto.randomUUID(), ctx.workspaceId, existing.id, now())
    : undefined

  return fieldsInOrder([
    ['setValues', setValues],
    ['reviewOrDoneTransition', transition.enteringInReview || transition.enteringDone],
    ['gateRejectionStatement', gateRejectionStatement],
    [
      'closing',
      isDoneState(newStatusCategory, resolvedStatusKey) || isCancelledState(newStatusCategory, resolvedStatusKey),
    ],
  ])
}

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
const completionReportCommentBody = function completionReportCommentBody(report: CompletionReport): string {
  const body = formatCompletionReportComment(report)
  const max = AddCommentSchema.shape.body.maxLength
  if (Predicate.isNotNullish(max) && body.length > max) {
    throw new ValidationError(
      validationIssues([], {
        completionReport: [
          `Completion report is too long: it is posted as a comment, which is limited to ${max} characters (this one formats to ${body.length})`,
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
      validationIssues(['Cannot change type: this epic still has child issues — move or remove them first'], {}),
    )
  }
}

const buildUpdateSetValues = async function buildUpdateSetValues(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  { data, existing }: IssueChange,
): Promise<{
  setValues: SetValues
  recordCompletionReport: boolean
  gateRejectionStatement: D1PreparedStatement | undefined
  closing: boolean
}> {
  const setValues: SetValues = { updatedAt: now(), ...buildSimpleFields(data) }
  const statusFields = await applyStatusFields(ctx, data, existing)
  Object.assign(setValues, statusFields.setValues)
  const { reviewOrDoneTransition } = statusFields
  if ('typeId' in data) {
    const resolvedTypeId = await resolveTypeId(ctx, data.typeId)
    await assertNotDemotingEpicWithChildren(ctx, orm, { existing, newTypeId: resolvedTypeId })
    // oxlint-disable-next-line unicorn/no-null -- Clearing the issue type must remove the stored type reference.
    setValues.typeId = resolvedTypeId ?? null
  }
  /*
   * PROJ-293: only stamp/post the report when the issue actually transitions into
   * review or done — a title-only update carrying a completionReport must not
   * pre-stamp completion_report_at (which would later satisfy the human-done gate).
   */
  const recordCompletionReport = Boolean(data.completionReport) && reviewOrDoneTransition
  if (recordCompletionReport) {
    setValues.completionReportAt = now()
  }
  return fieldsInOrder([
    ['setValues', setValues],
    ['recordCompletionReport', recordCompletionReport],
    ['gateRejectionStatement', statusFields.gateRejectionStatement],
    ['closing', statusFields.closing],
  ])
}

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

/*
 * PROJ-869: body can be arbitrarily large and is already persisted on the issue row
 * itself and re-indexed into issues_fts on every update — storing it again in `diff`
 * (kept for the activity retention window) is the dominant source of the `activity`
 * table's growth. Record just that body changed, not the text itself; every other field
 * here is a small scalar, so those keep recording the actual (new) value.
 */
const buildUpdateDiffCore = function buildUpdateDiffCore(data: UpdateIssueData): Record<string, unknown> {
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
  return diff
}

const buildUpdateDiffRefs = function buildUpdateDiffRefs(data: UpdateIssueData): Record<string, unknown> {
  const diff: Record<string, unknown> = {}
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
  if ('parentId' in data && isNonEmptyText(data.parentId) && data.parentId !== existing.parentId) {
    await cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${data.parentId}`)
  }
}

const parseIssueUpdate = async function parseIssueUpdate(
  ctx: ServiceCtx,
  id: string,
  raw: unknown,
): Promise<UpdateIssueData> {
  const result = UpdateIssueSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  const data =
    'parentId' in result.data && isNonEmptyText(result.data.parentId)
      ? { ...result.data, parentId: await resolveIssueIdParam(ctx, result.data.parentId) }
      : result.data

  if ('parentId' in data && isNonEmptyText(data.parentId)) {
    await validateParent(ctx, data.parentId, id)
  }
  return data
}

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
   * PROJ-785: a non-null assigneeId must be a member of this workspace —
   * otherwise we'd persist a dangling or wrong-workspace user reference. `null`
   * (clearing the assignee) and "not provided" (key absent) both skip this.
   */
  if ('assigneeId' in data && isNonEmptyText(data.assigneeId)) {
    await requireWorkspaceMember(ctx, data.assigneeId)
  }
}

const buildIssueUpdateStatements = async function buildIssueUpdateStatements(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  { id, data, existing }: { id: string; data: UpdateIssueData; existing: ExistingIssue },
): Promise<{ statements: D1PreparedStatement[]; commentId: string; recordCompletionReport: boolean }> {
  const { setValues, recordCompletionReport, gateRejectionStatement, closing } = await buildUpdateSetValues(ctx, orm, {
    data,
    existing,
  })

  /*
   * PROJ-870: validate custom fields before assembling their batch statements.
   */
  const cfWrites =
    data.customFields && Array.isArrayNonEmpty(Object.keys(data.customFields))
      ? await validateCustomFields(ctx.db, ctx.workspaceId, data.customFields)
      : []

  const commentId = crypto.randomUUID()
  const commentNow = now()
  const diff = { ...buildUpdateDiffCore(data), ...buildUpdateDiffRefs(data) }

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
      buildAddCommentInsertStatement(ctx, orm, {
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
    buildActivityInsertStatement(ctx, orm, {
      action: 'updated',
      diff,
      entityId: id,
      entityType: 'issue',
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
  if (isNonEmptyText(data.agentSessionId) && (await isLiveAgentSessionId(ctx, data.agentSessionId))) {
    statements.push(buildTouchAgentHeartbeatIfLiveStatement(ctx, data.agentSessionId))
  }

  return { statements, commentId, recordCompletionReport }
}

export const updateIssue = async function updateIssue(
  ctx: ServiceCtx,
  rawId: string,
  raw: unknown,
): Promise<{ ok: boolean }> {
  const id = await resolveIssueIdParam(ctx, rawId)
  const data = await parseIssueUpdate(ctx, id, raw)
  const orm = drizzle(ctx.db, { schema })

  const existing = await loadIssueForUpdate(ctx, orm, id)
  await authorizeIssueUpdate(ctx, existing.projectId, data)

  const { statements, commentId, recordCompletionReport } = await buildIssueUpdateStatements(ctx, orm, {
    id,
    data,
    existing,
  })

  await ctx.db.batch(statements)

  if (recordCompletionReport && data.completionReport) {
    await broadcastWorkspaceEvent(ctx, {
      type: 'comment.created',
      projectId: existing.projectId,
      data: { id: commentId, issueId: id, authorId: ctx.userId },
    })
  }

  await invalidateUpdateCaches(ctx, data, existing)

  const isStatusChange = Predicate.isNotNullish(data.status) || Option.isSome(Option.fromUndefinedOr(data.statusId))
  await broadcastWorkspaceEvent(ctx, {
    type: isStatusChange ? 'issue.status_changed' : 'issue.updated',
    projectId: existing.projectId,
    data: { id, updates: data },
  })

  return { ok: true }
}
