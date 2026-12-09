import { Effect, Predicate, Schema } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { decodeEffectWith, decodeEntityId, decodeStrictEffectWith } from '#contracts/inputs/common.ts'
import { GetIssuesBatchSchema } from '#contracts/inputs/issues.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { d1Commands } from '#db/reylo.ts'
import * as issueQueries from '#services/issues.ts'

import { effectiveProjectRole, isWorkspaceAdmin, visibleProjectPredicate } from './access.ts'
import { insertActivity } from './activity.ts'
import * as cache from './cache.ts'
import { ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { resolveIssueReference } from './issue-lookup.ts'
import { withIssueUrl } from './issue-read.ts'
import type { BatchIssuesPage } from './issue-read.ts'
import { deleteR2Keys } from './r2-delete.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import findIssueForDeletionQuery from './sql/find-issue-for-deletion.sql'
import listIssueFileAttachmentKeysQuery from './sql/list-issue-file-attachment-keys.sql'
import type { ServiceCtx } from './types.ts'

const finishIssueDeletion = Effect.fn('finishIssueDeletion')(function* (
  ctx: ServiceCtx,
  { id, affected, parentId }: { id: string; affected: { id: string }[]; parentId: string | null },
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  yield* insertActivity(ctx, { action: 'deleted', entityId: id, entityType: 'issue' })
  const toInvalidate = new Set([id, ...affected.map((result) => result.id)])
  if (isNonEmptyText(parentId)) {
    toInvalidate.add(parentId)
  }
  yield* Effect.promise(async () =>
    Promise.all([...toInvalidate].map(async (iid) => cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${iid}`))),
  )
})

const authorizeIssueDeletion = Effect.fn('authorizeIssueDeletion')(function* (
  ctx: ServiceCtx,
  projectId: string,
): Effect.fn.Return<void, ForbiddenError> {
  if (!isWorkspaceAdmin(ctx.role)) {
    const projRole = yield* effectiveProjectRole(ctx, projectId)
    if (projRole !== 'admin') {
      yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
    }
  }
})

interface IssueDeletionTarget {
  id: string
  existing: { parentId: string | null; projectId: string }
}

const readIssueForDeletion = Effect.fn('readIssueForDeletion')(function* (
  ctx: ServiceCtx,
  rawId: string,
): Effect.fn.Return<IssueDeletionTarget, unknown> {
  const id = yield* resolveIssueReference(ctx, rawId, 'Issue not found')
  yield* decodeEffectWith(decodeEntityId, id)
  const existing = yield* d1Commands(ctx.db).run(findIssueForDeletionQuery, { id, workspaceId: ctx.workspaceId })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Issue not found'))
  }
  return { id, existing }
})

const readIssueFileAttachmentKeys = (ctx: ServiceCtx, id: string): Effect.Effect<string[]> =>
  d1Commands(ctx.db)
    .run(listIssueFileAttachmentKeysQuery, { id, workspaceId: ctx.workspaceId })
    .pipe(Effect.map((attachments) => attachments.map((attachment) => attachment.r2Key).filter(Boolean)))

const buildIssueDeletionStatements = function buildIssueDeletionStatements(
  ctx: ServiceCtx,
  id: string,
): D1PreparedStatement[] {
  return [
    ctx.db.prepare('DELETE FROM issues WHERE id = ? AND workspace_id = ?').bind(id, ctx.workspaceId),
    ctx.db.prepare('DELETE FROM issues_fts WHERE issue_id = ? AND workspace_id = ?').bind(id, ctx.workspaceId),
    ctx.db.prepare('DELETE FROM share_tokens WHERE issue_id = ? AND workspace_id = ?').bind(id, ctx.workspaceId),
    ctx.db.prepare('DELETE FROM issue_comments WHERE issue_id = ?').bind(id),
    ctx.db.prepare('DELETE FROM issue_links WHERE source_issue_id = ? OR target_issue_id = ?').bind(id, id),
    ctx.db.prepare('DELETE FROM custom_field_values WHERE issue_id = ?').bind(id),
    ctx.db.prepare('DELETE FROM issue_file_claims WHERE issue_id = ?').bind(id),
    ctx.db.prepare('DELETE FROM issue_leases WHERE issue_id = ?').bind(id),
    ctx.db.prepare('DELETE FROM claim_conflicts WHERE rejected_issue_id = ? OR holding_issue_id = ?').bind(id, id),
    ctx.db.prepare('DELETE FROM wip_cap_denials WHERE issue_id = ?').bind(id),
    ctx.db.prepare('DELETE FROM issue_gate_rejections WHERE issue_id = ?').bind(id),
    ctx.db
      .prepare("DELETE FROM attachments WHERE workspace_id = ? AND entity_type = 'issue' AND entity_id = ?")
      .bind(ctx.workspaceId, id),
    ctx.db
      .prepare('UPDATE agent_sessions SET issue_id = NULL WHERE issue_id = ? AND workspace_id = ?')
      .bind(id, ctx.workspaceId),
    ctx.db
      .prepare('UPDATE feedback SET linked_issue_id = NULL WHERE linked_issue_id = ? AND workspace_id = ?')
      .bind(id, ctx.workspaceId),
    ctx.db
      .prepare('UPDATE issues SET parent_id = NULL WHERE parent_id = ? AND workspace_id = ?')
      .bind(id, ctx.workspaceId),
  ]
}

export const deleteIssue = Effect.fn('deleteIssue')(function* (
  ctx: ServiceCtx,
  rawId: string,
): Effect.fn.Return<{ ok: boolean }, unknown, SecureRandom.SecureRandom> {
  const { id, existing } = yield* readIssueForDeletion(ctx, rawId)

  yield* authorizeIssueDeletion(ctx, existing.projectId)

  const r2Keys = yield* readIssueFileAttachmentKeys(ctx, id)
  const affected = yield* d1Commands(ctx.db).runDynamicAll<{ id: string }>({
    params: [id, ctx.workspaceId],
    sql: `SELECT target_issue_id AS id FROM issue_links WHERE source_issue_id = ?1
      UNION SELECT source_issue_id FROM issue_links WHERE target_issue_id = ?1
      UNION SELECT id FROM issues WHERE parent_id = ?1 AND workspace_id = ?2`,
  })

  const deleteStatements = buildIssueDeletionStatements(ctx, id)
  yield* d1Commands(ctx.db).batch(deleteStatements)

  yield* Effect.promise(async () =>
    deleteR2Keys(ctx.r2, r2Keys, (error, batch) => {
      hostDiagnostics.error('deleteIssue: R2 cleanup failed', {
        id,
        r2Keys: batch,
        err: globalThis.String(error),
      })
    }),
  )

  yield* finishIssueDeletion(ctx, { id, affected, parentId: existing.parentId })

  yield* Effect.promise(async () =>
    broadcastWorkspaceEvent(ctx, { type: 'issue.deleted', projectId: existing.projectId, data: { id } }),
  )

  return { ok: true }
}, Effect.uninterruptible)

export const { ISSUE_REF_PATTERN } = issueQueries
export { createIssue, createIssueFromFeedback } from './issue-creation.ts'
export { resolveIssueIdParam } from './issue-lookup.ts'
export { getIssue, getPrioritizedIssues, listIssues, searchIssues } from './issue-read.ts'
export { updateIssue } from './issue-update.ts'

const decodeGetIssuesBatch = Schema.decodeUnknownResult(GetIssuesBatchSchema, { onExcessProperty: 'error' })

export const getIssuesBatch = Effect.fn('getIssuesBatch')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<BatchIssuesPage, unknown> {
  const data = yield* decodeStrictEffectWith(decodeGetIssuesBatch, raw)
  const invalidRef = (data.refs ?? []).find((ref) => !ISSUE_REF_PATTERN.test(ref))
  if (Predicate.isNotNullish(invalidRef)) {
    return yield* Effect.fail(
      new ValidationError(validationIssues([`Invalid ref: ${invalidRef} (expected KEY-NUMBER)`])),
    )
  }
  const { refs, ids, includeBody } = data
  const page = yield* issueQueries.getIssuesBatch(ctx.db, ctx.workspaceId, {
    includeBody,
    ...(refs ? { refs: [...refs] } : undefined),
    ...(ids ? { ids: [...ids] } : undefined),
    visibility: visibleProjectPredicate(ctx, 'issues.project_id'),
  })
  return { ...page, items: page.items.map((item) => withIssueUrl(item)) }
})
