import { Array, Effect, Option, Predicate, Schema, identity } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { IssueCommentText } from '#contracts/free-text.ts'
import { decodeStrictEffectWith } from '#contracts/inputs/common.ts'
import { UpdateIssueSchema } from '#contracts/inputs/issues.ts'
import { MAX_ISSUE_COMMENT_LENGTH } from '#contracts/issue-limits.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { SQLITE_TRUE } from '#db'
import { SQL_NULL, d1Commands } from '#db/reylo.ts'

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
  buildIssueUpdateStatement,
  classifyStatusTransition,
  isCancelledState,
  isDoneState,
  now,
  requireIssueProjectWrite,
} from './issue-write-context.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import { buildCloseIssueReviewTargetsStatement } from './review-targets.ts'
import countChildIssuesQuery from './sql/count-child-issues.sql'
import findTaskTypeKeyQuery from './sql/find-task-type-key.sql'
import loadIssueForUpdateQuery from './sql/load-issue-for-update.sql'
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
    closing: boolean
  }>,
  unknown,
  SecureRandom.SecureRandom
> {
  if (!changesStatus(data)) {
    return Option.none()
  }

  const resolved = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      resolveStatus(ctx, {
        statusId: data.statusId,
        legacyStatus: data.status,
        legacyOnly: data.clear?.includes('statusId'),
      }),
  })
  const { id: resolvedStatusId, key: resolvedStatusKey } = resolved
  const newStatusCategory = resolved.category

  const newIsReviewStep = resolved.isReviewStep
  const transition = classifyStatusTransition(existing, resolved)
  yield* Effect.tryPromise({ catch: identity, try: async () => assertReviewGate(ctx, { data, existing }, transition) })

  setValues.status = resolvedStatusKey
  setValues.statusId = resolvedStatusId ?? SQL_NULL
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

const assertNotDemotingEpicWithChildren = Effect.fn('assertNotDemotingEpicWithChildren')(function* (
  ctx: ServiceCtx,
  { existing, newTypeId }: { existing: ExistingIssue; newTypeId: string | undefined },
): Effect.fn.Return<void, ValidationError> {
  if (!isNonEmptyText(existing.typeId) || existing.typeId === newTypeId) {
    return
  }

  const commands = d1Commands(ctx.db)
  const currentType = yield* commands.run(findTaskTypeKeyQuery, {
    id: existing.typeId,
    workspaceId: ctx.workspaceId,
  })
  if (currentType?.key !== 'epic') {
    return
  }

  const { count: childCount } = yield* commands.run(countChildIssuesQuery, {
    parentId: existing.id,
    workspaceId: ctx.workspaceId,
  })
  if (childCount > NO_CHILD_ISSUES) {
    yield* Effect.fail(
      new ValidationError(
        validationIssues(['Cannot change type: this epic still has child issues — move or remove them first']),
      ),
    )
  }
})

const buildUpdateSetValues = Effect.fn('buildUpdateSetValues')(function* (
  ctx: ServiceCtx,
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
    yield* assertNotDemotingEpicWithChildren(ctx, { existing, newTypeId: undefined })
    setValues.typeId = SQL_NULL
  } else if (isNonEmptyText(typeId)) {
    const resolvedTypeId = yield* Effect.tryPromise({ catch: identity, try: async () => resolveTypeId(ctx, typeId) })
    yield* assertNotDemotingEpicWithChildren(ctx, { existing, newTypeId: resolvedTypeId })
    setValues.typeId = resolvedTypeId
  }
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

  if (isNonEmptyText(existing.parentId)) {
    await cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${existing.parentId}`)
  }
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
    yield* Effect.tryPromise({
      catch: identity,
      try: async () => {
        await validateParent(ctx, parentId, id)
      },
    })
  }
  return data
})

const loadIssueForUpdate = Effect.fn('loadIssueForUpdate')(function* (
  ctx: ServiceCtx,
  id: string,
): Effect.fn.Return<ExistingIssue & { projectId: string }, NotFoundError> {
  const existingRow = yield* d1Commands(ctx.db).run(loadIssueForUpdateQuery, {
    id,
    statusWorkspaceId: ctx.workspaceId,
    workspaceId: ctx.workspaceId,
  })
  if (!existingRow) {
    return yield* Effect.fail(new NotFoundError('Issue not found'))
  }
  const { statusReviewFlag, ...existingFields } = existingRow
  return {
    ...existingFields,
    statusIsReviewStep: Predicate.isNotNullish(statusReviewFlag)
      ? statusReviewFlag === SQLITE_TRUE
      : existingRow.status === 'in_review',
  }
})

const authorizeIssueUpdate = async function authorizeIssueUpdate(
  ctx: ServiceCtx,
  projectId: string,
  data: UpdateIssueData,
): Promise<void> {
  await requireIssueProjectWrite(ctx, projectId, 'Issue not found')

  if (isNonEmptyText(data.agentSessionId)) {
    await assertAgentSessionAccess(ctx, data.agentSessionId)
  }

  if (isNonEmptyText(data.assigneeId)) {
    await requireWorkspaceMember(ctx, data.assigneeId)
  }
}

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
  { id, data, existing, diff }: IssueChange & { id: string; diff: Record<string, unknown> },
): Effect.fn.Return<
  { statements: D1PreparedStatement[]; commentId: string; recordCompletionReport: boolean },
  unknown,
  SecureRandom.SecureRandom
> {
  const { setValues, recordCompletionReport, gateRejectionStatement, closing } = yield* buildUpdateSetValues(ctx, {
    data,
    existing,
  })

  const { customFields } = data
  const cfWrites =
    customFields && Array.isArrayNonEmpty(Object.keys(customFields))
      ? yield* Effect.tryPromise({
          catch: identity,
          try: async () => validateCustomFields(ctx.db, ctx.workspaceId, customFields),
        })
      : []

  const commentId = yield* commandUuid
  const commentNow = now()

  const statements: D1PreparedStatement[] = [buildIssueUpdateStatement(ctx, id, setValues)]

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
    yield* buildActivityInsertStatement(ctx, {
      action: 'updated',
      diff,
      entityId: id,
    }),
  )

  if (closing) {
    statements.push(
      buildReleaseLeaseForClosedIssueStatement(ctx, id),
      buildReleaseClaimsForClosedIssueStatement(ctx, id),
      buildCloseIssueReviewTargetsStatement(ctx, { issueId: id }),
    )
  }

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

  const existing = yield* loadIssueForUpdate(ctx, id)
  yield* Effect.tryPromise({ catch: identity, try: async () => authorizeIssueUpdate(ctx, existing.projectId, data) })

  const diff = buildIssueActivityDiff(data)
  if (Option.isNone(diff)) {
    const heartbeat = yield* issueHeartbeat(ctx, data.agentSessionId)
    if (Option.isSome(heartbeat)) {
      yield* d1Commands(ctx.db).batch([heartbeat.value])
    }
    return { ok: true }
  }

  const { statements, commentId, recordCompletionReport } = yield* buildIssueUpdateStatements(ctx, {
    id,
    data,
    existing,
    diff: diff.value,
  })

  yield* d1Commands(ctx.db).batch(statements)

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
