import { and, asc, eq, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm'
import { Array, Iterable, Predicate, Number } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'
import * as wikiData from '#services/wiki.ts'

import { isWorkspaceAdmin } from './access.ts'
import { ForbiddenError } from './errors.ts'
import { deleteR2Keys } from './r2-delete.ts'
import { inChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { deleteWikiDraftsForPages } from './wiki-drafts.ts'
import { deleteWikiLinksForPages, repointIncomingLinks } from './wiki-links.ts'
import { WIKI_TRASH_RETENTION_SECONDS } from './wiki-page-trash-shared.ts'
import { deleteWikiWatchersForPages } from './wiki-watchers.ts'

/*
 * PROJ-485: re-exported so routes/wiki.ts and mcp/wiki.ts only need to import from this
 * module, matching every other domain function's entry point.
 */
export { backfillWikiLinks, listBrokenWikiLinks } from './wiki-links.ts'

export const { buildUnifiedDiff } = wikiData

/*
 * PROJ-816: must run BEFORE the pages themselves are deleted (it finds the FTS rowids
 * through wiki_pages.search_rowid).
 * PROJ-486: chunked so a cascade delete of a large subtree stays under D1's 100-bound
 * parameter cap (services/sql.ts#inChunks).
 */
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

/*
 * PROJ-426: file attachments uploaded directly to a wiki page (entityType="wiki_page",
 * entityId=pageId) aren't covered by the FK cascade on linkedWikiPageId — that column is
 * only set for wiki_ref pointer attachments elsewhere that link to this page. Delete the
 * R2 objects before dropping the rows, mirroring mcp/files.ts's delete_attachment handler.
 * PROJ-865: R2 accepts up to 1,000 keys per delete() call — batch into arrays instead
 * of one subrequest per file. `workspace_id` is included on both the select and the two
 * deletes below: `attachments` has no other index that narrows a purge-scale scan, so an
 * unscoped query here was effectively `SCAN attachments` across every tenant.
 */
const deleteWikiPageAttachments = async function deleteWikiPageAttachments(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle<typeof schema>>,
  pageIds: string[],
): Promise<void> {
  const fileAttachments = await orm
    .select({ r2Key: schema.attachments.r2Key })
    .from(schema.attachments)
    .where(
      and(
        eq(schema.attachments.workspaceId, ctx.workspaceId),
        eq(schema.attachments.entityType, 'wiki_page'),
        inArray(schema.attachments.entityId, pageIds),
        eq(schema.attachments.kind, 'file'),
      ),
    )
  const r2Keys = fileAttachments.map((attachment) => attachment.r2Key).filter(Boolean)
  await deleteR2Keys(ctx.r2, r2Keys)

  await orm
    .delete(schema.attachments)
    .where(
      and(
        eq(schema.attachments.workspaceId, ctx.workspaceId),
        eq(schema.attachments.entityType, 'wiki_page'),
        inArray(schema.attachments.entityId, pageIds),
      ),
    )

  /*
   * PROJ-407: mirror the migration's ON DELETE CASCADE at the app level too, since
   * D1 does not guarantee FK enforcement is on for every connection. wiki_ref pointer
   * rows have no R2 object (r2Key is "").
   */
  await orm
    .delete(schema.attachments)
    .where(
      and(eq(schema.attachments.workspaceId, ctx.workspaceId), inArray(schema.attachments.linkedWikiPageId, pageIds)),
    )
}

/*
 * PROJ-496 (R14): permanently removes every page in this workspace that's been trashed
 * for at least WIKI_TRASH_RETENTION_SECONDS — R2 attachment objects, wiki_revisions,
 * wiki_links, wiki_watchers, wiki_drafts, wiki_fts rows, and wiki_redirects that were
 * left in place at (soft) delete time, plus a re-parent fixup for any live child left
 * pointing at a page in this batch. Owner/admin only, same as backfill_wiki_links —
 * this is a maintenance action over the whole workspace, not scoped to a single
 * project's grants. Also reachable via a daily Workers Cron Trigger (see the
 * `scheduled` handler in worker.ts, which iterates every workspace) in addition to the
 * manual REST/MCP call.
 * PROJ-865: default per-invocation page cap. A workspace with thousands of expired pages
 * would otherwise run this whole function (attachments, FTS, revisions, links, redirects —
 * roughly a dozen D1/R2 calls per page once chunked) unbounded in one cron tick; ~200 pages
 * keeps a single call's cost predictable and lets the cron's KV cursor (worker.ts) revisit
 * the same workspace on the next run for the remainder instead of moving on and starving it.
 */
const PREFIX_START_INDEX = 0
export const WIKI_TRASH_PURGE_DEFAULT_PAGE_LIMIT = 200

const NO_WIKI_PAGES_PURGED = 0

const reparentChildrenOfPurgedPages = async function reparentChildrenOfPurgedPages(
  orm: ReturnType<typeof drizzle>,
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
  /*
   * PROJ-865: one UPDATE per (target, chunk) instead of one per purged page — pages
   * resolving to the same surviving ancestor (almost always the common case: most
   * purged batches share few distinct reparent targets) share a single statement, and
   * `inChunks` still caps each statement's bound `parent_id IN (...)` list at D1's limit.
   */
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
  // oxlint-disable-next-line rules/no-for-loops -- Reparent each group to its surviving ancestor in order and stop before later groups on failure.
  for (const [target, purgedIds] of idsByTarget) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Finish all D1 chunks for this target before starting the next target or attachment cleanup.
    await inChunks(purgedIds, async (chunk) => {
      await orm
        .update(schema.wikiPages)
        // oxlint-disable-next-line unicorn/no-null -- The purge moves surviving children to the root when no ancestor survives.
        .set({ parentId: target ?? null, version: sql`${schema.wikiPages.version} + 1` })
        .where(and(inArray(schema.wikiPages.parentId, chunk), isNull(schema.wikiPages.deletedAt)))
      return []
    })
  }
}

const purgeWikiPageRows = async function purgeWikiPageRows(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle<typeof schema>>,
  ids: string[],
): Promise<void> {
  await inChunks(ids, async (chunk) => {
    await deleteWikiPageAttachments(ctx, orm, chunk)
    return []
  })
  /*
   * PROJ-814: re-point incoming links to another live match (else unresolve) BEFORE the
   * pages are deleted — once they're gone, ON DELETE SET NULL (where enforced) would
   * already have cleared target_page_id and there'd be nothing left to re-point.
   */
  await repointIncomingLinks(ctx, ids)
  // PROJ-816: before the pages go
  await deleteWikiFtsEntries(ctx, ids)
  await inChunks(ids, async (chunk) => {
    await orm.delete(schema.wikiRevisions).where(inArray(schema.wikiRevisions.pageId, chunk))
    return []
  })
  await inChunks(ids, async (chunk) => {
    await orm.delete(schema.wikiPages).where(inArray(schema.wikiPages.id, chunk))
    return []
  })
  await deleteWikiLinksForPages(ctx, ids)
  await deleteWikiWatchersForPages(ctx, ids)
  await deleteWikiDraftsForPages(ctx, ids)
  /*
   * PROJ-407-style defensive cleanup, same rationale as every other per-table helper
   * here: D1 doesn't guarantee FK enforcement on every connection, so wiki_redirects'
   * ON DELETE CASCADE on page_id is mirrored explicitly.
   */
  await inChunks(ids, async (chunk) => {
    await orm
      .delete(schema.wikiRedirects)
      .where(and(eq(schema.wikiRedirects.workspaceId, ctx.workspaceId), inArray(schema.wikiRedirects.pageId, chunk)))
    return []
  })
}

export const purgeExpiredWikiPages = async function purgeExpiredWikiPages(
  ctx: ServiceCtx,
  options: { limit?: number } = {},
): Promise<{ purgedCount: number; purgedIds: string[]; moreExpired: boolean }> {
  if (!isWorkspaceAdmin(ctx.role)) {
    throw new ForbiddenError('Insufficient permissions')
  }

  const limit = options.limit ?? WIKI_TRASH_PURGE_DEFAULT_PAGE_LIMIT
  const orm = drizzle(ctx.db, { schema })
  const cutoff = currentEpochSeconds() - WIKI_TRASH_RETENTION_SECONDS
  /*
   * PROJ-865: ORDER BY deleted_at (oldest-expired-first) + LIMIT bounds this call's work;
   * fetching limit+1 tells us whether more expired pages remain without a second COUNT
   * query. Oldest-first also means a workspace that's never been purged before works
   * through its backlog in FIFO order across repeated runs.
   */
  const expiredPlusOne = await orm
    .select({ id: schema.wikiPages.id, parentId: schema.wikiPages.parentId })
    .from(schema.wikiPages)
    .where(
      and(
        eq(schema.wikiPages.workspaceId, ctx.workspaceId),
        isNotNull(schema.wikiPages.deletedAt),
        lte(schema.wikiPages.deletedAt, cutoff),
      ),
    )
    .orderBy(asc(schema.wikiPages.deletedAt))
    .limit(Number.increment(limit))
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

  /*
   * PROJ-238/PROJ-496: a live child can end up pointing at a page that's about to be
   * purged — e.g. it was cascade-trashed alongside its parent, then undeleted on its
   * own while the parent stayed in the trash. parent_id has no FK, so without this
   * fixup a purge would leave it dangling. Walk each purged page's parent chain past
   * any other page that's ALSO being purged in this batch, mirroring deleteWikiPage's
   * re-parent-to-nearest-surviving-ancestor behavior.
   */
  await reparentChildrenOfPurgedPages(orm, expired)

  await purgeWikiPageRows(ctx, orm, ids)

  return fieldsInOrder([
    ['purgedCount', ids.length],
    ['purgedIds', ids],
    ['moreExpired', moreExpired],
  ])
}

export { newSearchRowid } from './wiki-page-search-rowid.ts'
export { buildDefaultWikiTemplateStatements, seedDefaultWikiTemplates } from './wiki-template-seed.ts'

export {
  getWikiBacklinks,
  getWikiPage,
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
