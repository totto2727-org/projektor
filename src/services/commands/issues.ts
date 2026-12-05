import { and, eq, or } from 'drizzle-orm'
import { Effect, Iterable } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import { z } from 'zod'

import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { IdSchema } from '#contracts/inputs/common.ts'
import { GetIssuesBatchSchema } from '#contracts/inputs/issues.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { drizzle, schema } from '#db'
import * as issueQueries from '#services/issues.ts'

import { effectiveProjectRole, isWorkspaceAdmin, visibleProjectPredicate } from './access.ts'
import { insertActivity } from './activity.ts'
import * as cache from './cache.ts'
import { ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { resolveIssueReference } from './issue-lookup.ts'
import { withIssueUrl } from './issue-read.ts'
import type { BatchIssuesPage } from './issue-read.ts'
import { issueInWorkspace } from './issue-write-context.ts'
import { deleteR2Keys } from './r2-delete.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import { prepareQuery } from './sql.ts'
import type { ServiceCtx } from './types.ts'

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

const readIssueForDeletion = Effect.fn('readIssueForDeletion')(function* (
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  rawId: string,
): Effect.fn.Return<IssueDeletionTarget, unknown> {
  const id = yield* resolveIssueReference(ctx, rawId, 'Issue not found')
  const idCheck = IdSchema.safeParse(id)
  if (!idCheck.success) {
    throw new ValidationError(validationIssues(z.flattenError(idCheck.error).formErrors, {}))
  }
  const existing = yield* Effect.promise(async () =>
    orm
      .select({ parentId: schema.issues.parentId, projectId: schema.issues.projectId })
      .from(schema.issues)
      .where(issueInWorkspace(ctx, id))
      .get(),
  )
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
})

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

const buildIssueDeletionStatements = function buildIssueDeletionStatements(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  id: string,
): D1PreparedStatement[] {
  return [
    prepareQuery(ctx.db, orm.delete(schema.issues).where(issueInWorkspace(ctx, id)).toSQL()),
    ctx.db.prepare('DELETE FROM issues_fts WHERE issue_id = ? AND workspace_id = ?').bind(id, ctx.workspaceId),
    /* Table share_tokens has no FK at all (0017), so nothing ever removed a deleted issue's
     * public share links. */
    ctx.db.prepare('DELETE FROM share_tokens WHERE issue_id = ? AND workspace_id = ?').bind(id, ctx.workspaceId),
    // ON DELETE CASCADE rows — delete outright.
    prepareQuery(ctx.db, orm.delete(schema.issueComments).where(eq(schema.issueComments.issueId, id)).toSQL()),
    prepareQuery(ctx.db, orm.delete(schema.issueLinks).where(issueLinkEndpoints(id)).toSQL()),
    prepareQuery(ctx.db, orm.delete(schema.customFieldValues).where(eq(schema.customFieldValues.issueId, id)).toSQL()),
    prepareQuery(ctx.db, orm.delete(schema.issueFileClaims).where(eq(schema.issueFileClaims.issueId, id)).toSQL()),
    prepareQuery(ctx.db, orm.delete(schema.issueLeases).where(eq(schema.issueLeases.issueId, id)).toSQL()),
    prepareQuery(ctx.db, orm.delete(schema.claimConflicts).where(issueConflictEndpoints(id)).toSQL()),
    prepareQuery(ctx.db, orm.delete(schema.wipCapDenials).where(eq(schema.wipCapDenials.issueId, id)).toSQL()),
    prepareQuery(
      ctx.db,
      orm.delete(schema.issueGateRejections).where(eq(schema.issueGateRejections.issueId, id)).toSQL(),
    ),
    prepareQuery(ctx.db, orm.delete(schema.attachments).where(issueAttachmentsInWorkspace(ctx, id)).toSQL()),
    // ON DELETE SET NULL rows — null the referencing column instead.
    prepareQuery(
      ctx.db,
      // oxlint-disable-next-line unicorn/no-null -- Deleting the issue must detach its surviving references.
      orm.update(schema.agentSessions).set({ issueId: null }).where(issueSessionsInWorkspace(ctx, id)).toSQL(),
    ),
    ctx.db
      .prepare('UPDATE feedback SET linked_issue_id = NULL WHERE linked_issue_id = ? AND workspace_id = ?')
      .bind(id, ctx.workspaceId),
    /*
     * Not a physically-declared FK (issues.parent_id carries no REFERENCES clause), but
     * the same dangling-reference risk: null child issues' parent_id.
     */
    prepareQuery(
      ctx.db,
      // oxlint-disable-next-line unicorn/no-null -- Deleting the issue must detach its surviving references.
      orm.update(schema.issues).set({ parentId: null }).where(issueChildrenInWorkspace(ctx, id)).toSQL(),
    ),
  ]
}

export const deleteIssue = Effect.fn('deleteIssue')(function* (
  ctx: ServiceCtx,
  rawId: string,
): Effect.fn.Return<{ ok: boolean }, unknown, SecureRandom.SecureRandom> {
  const orm = drizzle(ctx.db, { schema })
  const { id, existing } = yield* readIssueForDeletion(ctx, orm, rawId)

  yield* Effect.promise(async () => authorizeIssueDeletion(ctx, existing.projectId))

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
  const r2Keys = yield* Effect.promise(async () => readIssueFileAttachmentKeys(ctx, orm, id))
  /*
   * Issues whose cached payload mentions this one (link targets/sources, children) —
   * invalidated after the batch so they stop showing a deleted issue.
   */
  const affected = yield* Effect.promise(async () =>
    ctx.db
      .prepare(
        `SELECT target_issue_id AS id FROM issue_links WHERE source_issue_id = ?1
			 UNION SELECT source_issue_id FROM issue_links WHERE target_issue_id = ?1
			 UNION SELECT id FROM issues WHERE parent_id = ?1 AND workspace_id = ?2`,
      )
      .bind(id, ctx.workspaceId)
      .all<{ id: string }>(),
  )

  const deleteStatements = buildIssueDeletionStatements(ctx, orm, id)
  yield* Effect.promise(async () => ctx.db.batch(deleteStatements))

  /*
   * The issue is gone once the batch commits. Bound each storage request, and
   * continue other chunks if one fails so a large issue does not strand every object.
   */
  yield* Effect.promise(async () =>
    deleteR2Keys(ctx.r2, r2Keys, (error, batch) => {
      hostDiagnostics.error('deleteIssue: R2 cleanup failed', {
        id,
        r2Keys: batch,
        err: globalThis.String(error),
      })
    }),
  )

  yield* finishIssueDeletion(ctx, { id, affected: affected.results, parentId: existing.parentId })

  yield* Effect.promise(async () =>
    broadcastWorkspaceEvent(ctx, { type: 'issue.deleted', projectId: existing.projectId, data: { id } }),
  )

  return { ok: true }
}, Effect.uninterruptible)
export const { ISSUE_REF_PATTERN } = issueQueries
export { createIssue, createIssueFromFeedback } from './issue-creation.ts'
export { resolveIssueIdParam } from './issue-lookup.ts'
export { getIssueAsPromise as getIssue, getPrioritizedIssues, listIssues, searchIssues } from './issue-read.ts'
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
export const getIssuesBatch = Effect.fn('getIssuesBatch')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<BatchIssuesPage, unknown> {
  const result = GetIssuesBatchSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  Iterable.forEach(result.data.refs ?? [], (ref) => {
    if (!ISSUE_REF_PATTERN.test(ref)) {
      throw new ValidationError(validationIssues([`Invalid ref: ${ref} (expected KEY-NUMBER)`], {}))
    }
  })
  const page = yield* issueQueries.getIssuesBatch(ctx.db, ctx.workspaceId, {
    ...result.data,
    visibility: visibleProjectPredicate(ctx, schema.issues.projectId),
  })
  return { ...page, items: page.items.map((item) => withIssueUrl(item)) }
})
