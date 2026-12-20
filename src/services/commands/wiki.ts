import { Array, Effect, Iterable, Number, Predicate } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { d1Commands, runD1Query, sqlNullable } from '#db/reylo.ts'
import * as wikiData from '#services/wiki.ts'

import { isWorkspaceAdmin } from './access.ts'
import { ForbiddenError } from './errors.ts'
import { deleteR2Keys } from './r2-delete.ts'
import { inChunks } from './sql.ts'
import deleteWikiPageAttachmentsQuery from './sql/delete-wiki-page-attachments.sql'
import deleteWikiPagesByIdsQuery from './sql/delete-wiki-pages-by-ids.sql'
import deleteWikiRedirectsForPagesQuery from './sql/delete-wiki-redirects-for-pages.sql'
import deleteWikiRefAttachmentsQuery from './sql/delete-wiki-ref-attachments.sql'
import deleteWikiRevisionsForPagesQuery from './sql/delete-wiki-revisions-for-pages.sql'
import listExpiredWikiPagesQuery from './sql/list-expired-wiki-pages.sql'
import listWikiPageAttachmentKeysQuery from './sql/list-wiki-page-attachment-keys.sql'
import reparentLiveChildrenOfPagesQuery from './sql/reparent-live-children-of-pages.sql'
import type { ServiceCtx } from './types.ts'
import { deleteWikiDraftsForPages } from './wiki-drafts.ts'
import { deleteWikiLinksForPages, repointIncomingLinks } from './wiki-links.ts'
import { WIKI_TRASH_RETENTION_SECONDS } from './wiki-page-trash-shared.ts'
import { deleteWikiWatchersForPages } from './wiki-watchers.ts'

export { backfillWikiLinks, listBrokenWikiLinks } from './wiki-links.ts'

export const { buildUnifiedDiff } = wikiData

const deleteWikiFtsEntries = async function deleteWikiFtsEntries(ctx: ServiceCtx, pageIds: string[]): Promise<void> {
  await inChunks(pageIds, async (chunk) => {
    const placeholders = chunk.map(() => '?').join(',')
    await ctx.db
      .prepare(
        `DELETE FROM wiki_fts WHERE rowid IN (
				   SELECT search_rowid FROM wiki_pages WHERE id IN (${placeholders}) AND workspace_id = ?)`,
      )
      .bind(...chunk, ctx.workspaceId)
      .run()
    return []
  })
}

const deleteWikiPageAttachments = async function deleteWikiPageAttachments(
  ctx: ServiceCtx,
  pageIds: string[],
): Promise<void> {
  const pageIdsJson = JSON.stringify(pageIds)
  const fileAttachments = await runD1Query(ctx.db, listWikiPageAttachmentKeysQuery, {
    pageIdsJson,
    workspaceId: ctx.workspaceId,
  })
  const r2Keys = fileAttachments.map((attachment) => attachment.r2Key).filter(Boolean)
  await deleteR2Keys(ctx.r2, r2Keys)

  await runD1Query(ctx.db, deleteWikiPageAttachmentsQuery, { pageIdsJson, workspaceId: ctx.workspaceId })
  await runD1Query(ctx.db, deleteWikiRefAttachmentsQuery, { pageIdsJson, workspaceId: ctx.workspaceId })
}

const PREFIX_START_INDEX = 0
export const WIKI_TRASH_PURGE_DEFAULT_PAGE_LIMIT = 200

const NO_WIKI_PAGES_PURGED = 0

const reparentChildrenOfPurgedPages = async function reparentChildrenOfPurgedPages(
  db: D1Database,
  expired: { id: string; parentId: string | null }[],
): Promise<void> {
  const ids = expired.map((page) => page.id)
  const parentById = new Map(expired.map((expiredPage) => [expiredPage.id, expiredPage.parentId]))
  const resolveReparentTarget = (id: string): string | undefined => {
    // oxlint-disable-next-line rules/no-let -- Follow deleted ancestors until the first surviving parent or a cycle.
    let current = parentById.get(id)
    const seen = new Set<string>()
    while (Predicate.isNotNullish(current) && parentById.has(current) && !seen.has(current)) {
      seen.add(current)
      current = parentById.get(current)
    }
    return current ?? undefined
  }
  const idsByTarget = new Map<string | undefined, string[]>()
  Iterable.forEach(ids, (id) => {
    const target = resolveReparentTarget(id)
    const group = idsByTarget.get(target)
    if (group) {
      group.push(id)
    } else {
      idsByTarget.set(target, [id])
    }
  })
  await globalThis.Array.fromAsync(idsByTarget, async ([target, purgedIds]) => {
    await inChunks(purgedIds, async (chunk) => {
      await runD1Query(db, reparentLiveChildrenOfPagesQuery, {
        parentIdsJson: JSON.stringify(chunk),
        targetParentId: sqlNullable(target),
      })
      return []
    })
  })
}

const purgeWikiPageRows = async function purgeWikiPageRows(ctx: ServiceCtx, ids: string[]): Promise<void> {
  await inChunks(ids, async (chunk) => {
    await deleteWikiPageAttachments(ctx, chunk)
    return []
  })
  await repointIncomingLinks(ctx, ids)
  await deleteWikiFtsEntries(ctx, ids)
  await inChunks(ids, async (chunk) => {
    await runD1Query(ctx.db, deleteWikiRevisionsForPagesQuery, { pageIdsJson: JSON.stringify(chunk) })
    return []
  })
  await inChunks(ids, async (chunk) => {
    await runD1Query(ctx.db, deleteWikiPagesByIdsQuery, { pageIdsJson: JSON.stringify(chunk) })
    return []
  })
  await deleteWikiLinksForPages(ctx, ids)
  await deleteWikiWatchersForPages(ctx, ids)
  await deleteWikiDraftsForPages(ctx, ids)
  await inChunks(ids, async (chunk) => {
    await runD1Query(ctx.db, deleteWikiRedirectsForPagesQuery, {
      pageIdsJson: JSON.stringify(chunk),
      workspaceId: ctx.workspaceId,
    })
    return []
  })
}

export const purgeExpiredWikiPages = Effect.fn('purgeExpiredWikiPages')(function* (
  ctx: ServiceCtx,
  options?: { limit?: number },
): Effect.fn.Return<{ purgedCount: number; purgedIds: string[]; moreExpired: boolean }, unknown> {
  if (!isWorkspaceAdmin(ctx.role)) {
    return yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }

  const limit = options?.limit ?? WIKI_TRASH_PURGE_DEFAULT_PAGE_LIMIT
  const cutoff = currentEpochSeconds() - WIKI_TRASH_RETENTION_SECONDS
  const expiredPlusOne = yield* d1Commands(ctx.db).run(listExpiredWikiPagesQuery, {
    cutoff,
    limit: Number.increment(limit),
    workspaceId: ctx.workspaceId,
  })
  const moreExpired = expiredPlusOne.length > limit
  const expired = moreExpired ? expiredPlusOne.slice(PREFIX_START_INDEX, limit) : expiredPlusOne
  const ids = expired.map((expiredPage) => expiredPage.id)
  if (Array.isArrayEmpty(ids)) {
    return fieldsInOrder([
      ['purgedCount', NO_WIKI_PAGES_PURGED],
      ['purgedIds', Array.empty<string>()],
      ['moreExpired', false],
    ])
  }

  yield* Effect.promise(async () => reparentChildrenOfPurgedPages(ctx.db, expired))
  yield* Effect.promise(async () => purgeWikiPageRows(ctx, ids))

  return fieldsInOrder([
    ['purgedCount', ids.length],
    ['purgedIds', ids],
    ['moreExpired', moreExpired],
  ])
})

export { newSearchRowid } from './wiki-page-search-rowid.ts'
export { buildDefaultWikiTemplateStatements, seedDefaultWikiTemplates } from './wiki-template-seed.ts'

export {
  getWikiBacklinks,
  getWikiRevision,
  getWikiRevisionDiff,
  getWikiTree,
  listStaleWikiPages,
  listWikiPages,
  listWikiRevisions,
  listWikiTemplates,
  searchWiki,
} from './wiki-page-read.ts'

export { createWikiPage } from './wiki-page-create.ts'
export { RESERVED_WIKI_SLUGS } from './wiki-page-validation.ts'

export { updateWikiPage, verifyWikiPage } from './wiki-page-update.ts'
export { patchWikiPage } from './wiki-page-patch.ts'

export { deleteWikiPage } from './wiki-page-trash.ts'
export { listWikiTrash, undeleteWikiPage } from './wiki-page-restore.ts'
export { WIKI_TRASH_RETENTION_SECONDS } from './wiki-page-trash-shared.ts'
