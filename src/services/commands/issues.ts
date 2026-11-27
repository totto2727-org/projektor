import { and, eq, or } from 'drizzle-orm'
import type { SQLiteUpdateSetSource } from 'drizzle-orm/sqlite-core'
import { Effect, Iterable, Predicate } from 'effect'
import { z } from 'zod'

import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { IdSchema } from '#contracts/inputs/common.ts'
import { GetIssuesBatchSchema, UpdateIssueSchema } from '#contracts/inputs/issues.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema, SQL_NULL } from '#db'
import * as issueQueries from '#services/issues.ts'

import { canWriteProject, effectiveProjectRole, isWorkspaceAdmin, visibleProjectPredicate } from './access.ts'
import { recordActivity } from './activity.ts'
import * as cache from './cache.ts'
import { dorColumns } from './definition-of-ready.ts'
import { ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { resolveIssueIdParam } from './issue-lookup.ts'
import { withIssueUrl } from './issue-read.ts'
import type { BatchIssuesPage } from './issue-read.ts'
import { deleteR2Keys } from './r2-delete.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import { resolveStatus } from './task-statuses.ts'
import type { ServiceCtx } from './types.ts'

const REVIEW_BOUNCE_INCREMENT = 1

export const NO_CHILD_ISSUES = 0

export const EMPTY_PAGE_SIZE = 0

export const ISSUE_TTL = 300

/*
 * PROJ-870: turns a drizzle-built query into a D1PreparedStatement without executing it, so
 * it can be folded into a caller's own ctx.db.batch() array — same pattern as
 * services/wiki.ts and services/file-claims.ts.
 */
export const toD1Statement = function toD1Statement(
  ctx: ServiceCtx,
  query: Readonly<{ sql: string; params: unknown[] }>,
): D1PreparedStatement {
  return ctx.db.prepare(query.sql).bind(...query.params)
}

export const issueInWorkspace = function issueInWorkspace(ctx: ServiceCtx, id: string): ReturnType<typeof and> {
  return and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId))
}

const issueLinkEndpoints = function issueLinkEndpoints(id: string): ReturnType<typeof or> {
  return or(eq(schema.issueLinks.sourceIssueId, id), eq(schema.issueLinks.targetIssueId, id))
}

const issueConflictEndpoints = function issueConflictEndpoints(id: string): ReturnType<typeof or> {
  return or(eq(schema.claimConflicts.rejectedIssueId, id), eq(schema.claimConflicts.holdingIssueId, id))
}

const issueAttachmentsInWorkspace = function issueAttachmentsInWorkspace(
  ctx: ServiceCtx,
  id: string,
): ReturnType<typeof and> {
  return and(
    eq(schema.attachments.workspaceId, ctx.workspaceId),
    eq(schema.attachments.entityType, 'issue'),
    eq(schema.attachments.entityId, id),
  )
}

const issueSessionsInWorkspace = function issueSessionsInWorkspace(
  ctx: ServiceCtx,
  id: string,
): ReturnType<typeof and> {
  return and(eq(schema.agentSessions.issueId, id), eq(schema.agentSessions.workspaceId, ctx.workspaceId))
}

const issueChildrenInWorkspace = function issueChildrenInWorkspace(
  ctx: ServiceCtx,
  id: string,
): ReturnType<typeof and> {
  return and(eq(schema.issues.parentId, id), eq(schema.issues.workspaceId, ctx.workspaceId))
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
export const buildActivityInsertStatement = function buildActivityInsertStatement(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  opts: Readonly<{
    entityType: 'issue'
    entityId: string
    action: 'created' | 'updated'
    diff?: Record<string, unknown>
    requireExistingIssue?: boolean
  }>,
): D1PreparedStatement {
  if (opts.requireExistingIssue === true) {
    return ctx.db
      .prepare(`INSERT INTO activity (id,workspace_id,entity_type,entity_id,actor_id,action,diff,created_at)
      SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM issues WHERE id=? AND workspace_id=?)`)
      .bind(
        crypto.randomUUID(),
        ctx.workspaceId,
        opts.entityType,
        opts.entityId,
        ctx.userId,
        opts.action,
        opts.diff ? JSON.stringify(opts.diff) : SQL_NULL,
        now(),
        opts.entityId,
        ctx.workspaceId,
      )
  }
  const query = orm
    .insert(schema.activity)
    .values(
      fieldsInOrder([
        ['id', crypto.randomUUID()],
        ['workspaceId', ctx.workspaceId],
        ['entityType', opts.entityType],
        ['entityId', opts.entityId],
        ['actorId', ctx.userId],
        ['action', opts.action],
        ['diff', opts.diff ?? SQL_NULL],
        ['createdAt', now()],
      ]),
    )
    .toSQL()
  return ctx.db.prepare(query.sql).bind(...query.params)
}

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

export interface CreatedIssue {
  id: ReturnType<typeof crypto.randomUUID>
  number: number | undefined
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
    setValues.assigneeId = data.assigneeId ?? SQL_NULL
  }
  if (Predicate.isNotNullish(data.labels)) {
    setValues.labels = data.labels
  }
  if ('parentId' in data) {
    setValues.parentId = data.parentId ?? SQL_NULL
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
    return { completedAt: SQL_NULL }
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

const finishIssueDeletion = async function finishIssueDeletion(
  ctx: ServiceCtx,
  { id, affected, parentId }: { id: string; affected: { id: string }[]; parentId: string | null },
): Promise<void> {
  await recordActivity(ctx, { action: 'deleted', entityId: id, entityType: 'issue' })
  const toInvalidate = new Set([id, ...affected.map((result) => result.id)])
  if (isNonEmptyText(parentId)) {
    toInvalidate.add(parentId)
  }
  await Promise.all([...toInvalidate].map((iid) => cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${iid}`)))
}

const authorizeIssueDeletion = async function authorizeIssueDeletion(
  ctx: ServiceCtx,
  projectId: string,
): Promise<void> {
  /*
   * PROJ-311: deletion needs admin inside the project — workspace owner/admin bypass
   * groups; everyone else needs a project-admin grant.
   */
  if (!isWorkspaceAdmin(ctx.role)) {
    const projRole = await effectiveProjectRole(ctx, projectId)
    if (projRole !== 'admin') {
      throw new ForbiddenError('Insufficient permissions')
    }
  }
}

interface IssueDeletionTarget {
  id: string
  existing: { parentId: string | null; projectId: string }
}

const readIssueForDeletion = async function readIssueForDeletion(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  rawId: string,
): Promise<IssueDeletionTarget> {
  const id = await resolveIssueIdParam(ctx, rawId)
  const idCheck = IdSchema.safeParse(id)
  if (!idCheck.success) {
    throw new ValidationError(validationIssues(z.flattenError(idCheck.error).formErrors, {}))
  }
  const existing = await orm
    .select({ parentId: schema.issues.parentId, projectId: schema.issues.projectId })
    .from(schema.issues)
    .where(issueInWorkspace(ctx, id))
    .get()
  /*
   * PROJ-922: every dependent-row statement in deleteIssue keys on this id, several without a
   * workspace filter of their own — so the id MUST be proven to be in this workspace first, or
   * an admin of workspace A could wipe workspace B's comments/links/files by passing one of B's
   * issue UUIDs.
   */
  if (!existing) {
    throw new NotFoundError('Issue not found')
  }
  return { id, existing }
}

const readIssueFileAttachmentKeys = async function readIssueFileAttachmentKeys(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  id: string,
): Promise<string[]> {
  const attachments = await orm
    .select({ r2Key: schema.attachments.r2Key })
    .from(schema.attachments)
    .where(
      and(
        eq(schema.attachments.workspaceId, ctx.workspaceId),
        eq(schema.attachments.entityType, 'issue'),
        eq(schema.attachments.entityId, id),
        eq(schema.attachments.kind, 'file'),
      ),
    )
  return attachments.map((attachment) => attachment.r2Key).filter(Boolean)
}

export const deleteIssue = async function deleteIssue(ctx: ServiceCtx, rawId: string): Promise<{ ok: boolean }> {
  const orm = drizzle(ctx.db, { schema })
  const { id, existing } = await readIssueForDeletion(ctx, orm, rawId)

  await authorizeIssueDeletion(ctx, existing.projectId)

  /*
   * PROJ-922: D1 does not reliably enforce the FK ON DELETE CASCADE/SET NULL declared in
   * the schema (PROJ-407), so every row that references this issue must be cleaned up
   * explicitly here, in the same batch as the issue row itself — final list from
   * grepping root migrations/ for `REFERENCES issues`, plus two references that
   * exist without a physical FK constraint (issues.parent_id, attachments' polymorphic
   * entity_type/entity_id) but the same dangling-reference risk.
   *
   * R2 objects for "file"-kind attachments hanging directly off this issue
   * (entity_type='issue') are looked up before the batch (their D1 rows are deleted in
   * it) and removed only after the batch commits, so a failed batch never leaves
   * attachment metadata pointing at bytes we already destroyed.
   */
  const r2Keys = await readIssueFileAttachmentKeys(ctx, orm, id)
  /*
   * Issues whose cached payload mentions this one (link targets/sources, children) —
   * invalidated after the batch so they stop showing a deleted issue.
   */
  const affected = await ctx.db
    .prepare(
      `SELECT target_issue_id AS id FROM issue_links WHERE source_issue_id = ?1
			 UNION SELECT source_issue_id FROM issue_links WHERE target_issue_id = ?1
			 UNION SELECT id FROM issues WHERE parent_id = ?1 AND workspace_id = ?2`,
    )
    .bind(id, ctx.workspaceId)
    .all<{ id: string }>()

  const deleteStatements: D1PreparedStatement[] = [
    toD1Statement(ctx, orm.delete(schema.issues).where(issueInWorkspace(ctx, id)).toSQL()),
    ctx.db.prepare('DELETE FROM issues_fts WHERE issue_id = ? AND workspace_id = ?').bind(id, ctx.workspaceId),
    /* Table share_tokens has no FK at all (0017), so nothing ever removed a deleted issue's
     * public share links. */
    ctx.db.prepare('DELETE FROM share_tokens WHERE issue_id = ? AND workspace_id = ?').bind(id, ctx.workspaceId),
    // ON DELETE CASCADE rows — delete outright.
    toD1Statement(ctx, orm.delete(schema.issueComments).where(eq(schema.issueComments.issueId, id)).toSQL()),
    toD1Statement(ctx, orm.delete(schema.issueLinks).where(issueLinkEndpoints(id)).toSQL()),
    toD1Statement(ctx, orm.delete(schema.customFieldValues).where(eq(schema.customFieldValues.issueId, id)).toSQL()),
    toD1Statement(ctx, orm.delete(schema.issueFileClaims).where(eq(schema.issueFileClaims.issueId, id)).toSQL()),
    toD1Statement(ctx, orm.delete(schema.issueLeases).where(eq(schema.issueLeases.issueId, id)).toSQL()),
    toD1Statement(ctx, orm.delete(schema.claimConflicts).where(issueConflictEndpoints(id)).toSQL()),
    toD1Statement(ctx, orm.delete(schema.wipCapDenials).where(eq(schema.wipCapDenials.issueId, id)).toSQL()),
    toD1Statement(
      ctx,
      orm.delete(schema.issueGateRejections).where(eq(schema.issueGateRejections.issueId, id)).toSQL(),
    ),
    toD1Statement(ctx, orm.delete(schema.attachments).where(issueAttachmentsInWorkspace(ctx, id)).toSQL()),
    // ON DELETE SET NULL rows — null the referencing column instead.
    toD1Statement(
      ctx,
      orm.update(schema.agentSessions).set({ issueId: SQL_NULL }).where(issueSessionsInWorkspace(ctx, id)).toSQL(),
    ),
    ctx.db
      .prepare('UPDATE feedback SET linked_issue_id = NULL WHERE linked_issue_id = ? AND workspace_id = ?')
      .bind(id, ctx.workspaceId),
    /*
     * Not a physically-declared FK (issues.parent_id carries no REFERENCES clause), but
     * the same dangling-reference risk: null child issues' parent_id.
     */
    toD1Statement(
      ctx,
      orm.update(schema.issues).set({ parentId: SQL_NULL }).where(issueChildrenInWorkspace(ctx, id)).toSQL(),
    ),
  ]

  await ctx.db.batch(deleteStatements)

  /*
   * The issue is gone once the batch commits. Bound each storage request, and
   * continue other chunks if one fails so a large issue does not strand every object.
   */
  await deleteR2Keys(ctx.r2, r2Keys, (error, batch) => {
    hostDiagnostics.error('deleteIssue: R2 cleanup failed', {
      id,
      r2Keys: batch,
      err: globalThis.String(error),
    })
  })

  await finishIssueDeletion(ctx, { id, affected: affected.results, parentId: existing.parentId })

  await broadcastWorkspaceEvent(ctx, { type: 'issue.deleted', projectId: existing.projectId, data: { id } })

  return { ok: true }
}
export const { ISSUE_REF_PATTERN } = issueQueries
export { createIssue, createIssueFromFeedback } from './issue-creation.ts'
export { resolveIssueIdParam } from './issue-lookup.ts'
export { getIssue, getPrioritizedIssues, listIssues, searchIssues } from './issue-read.ts'
export { updateIssue } from './issue-update.ts'

/*
 * PROJ-931: fetch up to 50 issues in one call, by ref (KEY-NUMBER) and/or id, for agents
 * triaging many issues at once. Refs are resolved to ids first — one query per distinct
 * project key (batching the numbers for that key via inChunks) since a tuple IN
 * (project_id, number) isn't expressible through drizzle's inArray. The resolved ids are
 * then merged with any explicit ids and fetched in one inChunks-batched query, scoped by
 * workspace and project visibility like every other issue read. Shape matches listIssues'
 * items (customFields, no rollup/links) rather than getIssue's full shape, since loading
 * rollup/links per issue here would be an N+1 the batch is meant to avoid.
 */
export const getIssuesBatch = async function getIssuesBatch(ctx: ServiceCtx, raw: unknown): Promise<BatchIssuesPage> {
  const result = GetIssuesBatchSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  Iterable.forEach(result.data.refs ?? [], (ref) => {
    if (!ISSUE_REF_PATTERN.test(ref)) {
      throw new ValidationError(validationIssues([`Invalid ref: ${ref} (expected KEY-NUMBER)`], {}))
    }
  })
  const page = await Effect.runPromise(
    issueQueries.getIssuesBatch(
      ctx.db,
      ctx.workspaceId,
      result.data,
      visibleProjectPredicate(ctx, schema.issues.projectId) ?? undefined,
    ),
  )
  return { ...page, items: page.items.map((item) => withIssueUrl(item)) }
}
