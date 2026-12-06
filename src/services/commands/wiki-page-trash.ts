import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { Effect, Array } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import { flattenError } from 'zod'

import { IdSchema } from '#contracts/inputs/common.ts'
import { DeleteWikiPageOptionsSchema } from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'

import { recordActivity } from './activity.ts'
import { ValidationError, validationIssues } from './errors.ts'
import { inChunks, selectInChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { countBacklinkSources } from './wiki-links.ts'
import { resolvePageByIdOrSlug } from './wiki-page-resolve.ts'
import { collectDescendantIds, requireWikiDelete } from './wiki-page-trash-shared.ts'
import { wikiWriteUuid } from './wiki-page-write.ts'
import { notifyCascadeDescendantWatchers, notifyWikiWatchers } from './wiki-watchers.ts'

interface WikiTrashTarget {
  page: Pick<
    Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
    'id' | 'slug' | 'title' | 'projectId' | 'parentId' | 'isTemplate'
  >
  now: number
  deleteDiffBase: { slug: string; title: string; projectId?: string }
}

/*
 * PROJ-526: caps the deletedPageIds list written into a cascade delete's activity row —
 * an unbounded BFS result (collectDescendantIds has no depth/count limit) would otherwise
 * write an arbitrarily large JSON blob into a single activity row and every list_wiki_changes
 * response covering it. deletedCount always reports the true total regardless of truncation.
 */
const MAX_DELETED_PAGE_IDS = 500
const PREFIX_START_INDEX = 0

const SINGLE_WIKI_PAGE_DELETED = 1

/*
 * PROJ-496 (R14): deletes are now SOFT — this stamps deleted_at instead of removing
 * rows. Everything the pre-R14 hard delete used to clean up immediately (R2 attachment
 * objects, wiki_links, wiki_watchers, wiki_drafts, wiki_fts rows, wiki_redirects) now
 * waits for purgeExpiredWikiPages, 30 days later — see deleteWikiPageAttachments and
 * the other per-table helpers below, which purgeExpiredWikiPages calls directly.
 *
 * PROJ-509: resolved via resolvePageByIdOrSlug (id-or-slug + redirect fallback), same
 * as getWikiPage/updateWikiPage/getWikiBacklinks/listWikiRevisions/getWikiRevision —
 * a delete-by-old-slug-after-rename request resolves to the same page rather than
 * 404ing, for consistency across every other page-reference entry point.
 */
const trashWikiSubtree = Effect.fn('trashWikiSubtree')(function* (
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  { page, now, deleteDiffBase }: WikiTrashTarget,
): Effect.fn.Return<{ ok: boolean; deletedCount: number; linkedByCount: number }, unknown, SecureRandom.SecureRandom> {
  /*
   * PROJ-496: moves the WHOLE subtree to trash as a single unit — every id here gets
   * the same deleted_at AND trash_batch_id stamp, so undeleting the root later doesn't
   * leave descendants behind (undeleting a descendant independently is still possible,
   * see undeleteWikiPage's "orphan-in-trash" note). trash_batch_id (not deleted_at) is
   * what identifies batch membership in collectDescendantIds.
   */
  const descendantIds = yield* Effect.promise(async () =>
    collectDescendantIds(ctx.db, page.id, { kind: 'live', workspaceId: ctx.workspaceId }),
  )
  const allIds = [page.id, ...descendantIds]
  const trashBatchId = yield* wikiWriteUuid
  /*
   * PROJ-485: read before the trash stamp — not that it would change (soft delete
   * doesn't touch wiki_links), but kept for parity with the pre-R14 read-before-write
   * ordering and because a future purge racing this call shouldn't matter either way.
   */
  const linkedByCount = yield* Effect.promise(async () => countBacklinkSources(ctx, allIds))
  if (!page.isTemplate) {
    yield* Effect.promise(async () =>
      notifyWikiWatchers(ctx, {
        pageId: page.id,
        parentId: page.parentId,
        slug: page.slug,
        title: page.title,
        action: 'deleted',
      }),
    )
  }
  /*
   * PROJ-493: subtree watchers rooted at/above the cascade root got the single
   * notification above, but someone watching one of the DESCENDANTS directly would
   * otherwise hear nothing at all about their page being trashed.
   */
  if (Array.isArrayNonEmpty(descendantIds)) {
    const descendants = yield* Effect.promise(async () =>
      selectInChunks(orm, descendantIds, (chunk) =>
        orm
          .select(
            fieldsInOrder([
              ['id', schema.wikiPages.id],
              ['slug', schema.wikiPages.slug],
              ['title', schema.wikiPages.title],
              ['isTemplate', schema.wikiPages.isTemplate],
            ]),
          )
          .from(schema.wikiPages)
          .where(and(inArray(schema.wikiPages.id, chunk), eq(schema.wikiPages.workspaceId, ctx.workspaceId))),
      ),
    )
    yield* Effect.promise(async () => notifyCascadeDescendantWatchers(ctx, descendants))
  }
  yield* Effect.promise(async () =>
    inChunks(allIds, async (chunk) => {
      await orm
        .update(schema.wikiPages)
        .set({ deletedAt: now, trashBatchId, version: sql`${schema.wikiPages.version} + 1` })
        .where(inArray(schema.wikiPages.id, chunk))
      return []
    }),
  )
  /*
   * PROJ-814: links keep pointing at a trashed page (reads already treat a trashed
   * target as broken/hidden), so restore brings them back intact; a new page with the
   * same title/slug may claim them meanwhile (buildResolveIncomingLinksStatement).
   */
  yield* Effect.promise(async () =>
    recordActivity(ctx, {
      entityType: 'wiki_page',
      entityId: page.id,
      action: 'deleted',
      /*
       * PROJ-526: descendant ids so a list_wiki_changes poller can evict them from a
       * local mirror without a per-descendant activity row (which would make project
       * activity feeds noisier — see the ticket's rationale for this shape).
       */
      diff: {
        ...deleteDiffBase,
        cascade: true,
        deletedCount: allIds.length,
        deletedPageIds: allIds.slice(PREFIX_START_INDEX, MAX_DELETED_PAGE_IDS),
        deletedPageIdsTruncated: allIds.length > MAX_DELETED_PAGE_IDS,
      },
    }),
  )
  return fieldsInOrder([
    ['ok', true],
    ['deletedCount', allIds.length],
    ['linkedByCount', linkedByCount],
  ])
})

const trashSingleWikiPage = Effect.fn('trashSingleWikiPage')(function* (
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  { page, now, deleteDiffBase }: WikiTrashTarget,
): Effect.fn.Return<{ ok: boolean; deletedCount: number; linkedByCount: number }, unknown, SecureRandom.SecureRandom> {
  /*
   * PROJ-238: no FK constraint on parent_id, so a plain (non-cascade) trash would
   * otherwise leave children pointing at a parent that's no longer visible. Default
   * behavior is to promote them to the trashed page's own parent (which may be null,
   * i.e. the root) — unchanged by PROJ-496, this still runs against the LIVE children
   * (a child that's independently trashed keeps its own parent_id untouched, same as
   * the pre-R14 behavior for a hard-deleted child).
   */
  yield* Effect.promise(async () =>
    orm
      .update(schema.wikiPages)
      .set({ parentId: page.parentId ?? sql`NULL`, version: sql`${schema.wikiPages.version} + 1` })
      .where(and(eq(schema.wikiPages.parentId, page.id), isNull(schema.wikiPages.deletedAt))),
  )

  const linkedByCount = yield* Effect.promise(async () => countBacklinkSources(ctx, [page.id]))
  if (!page.isTemplate) {
    yield* Effect.promise(async () =>
      notifyWikiWatchers(ctx, {
        pageId: page.id,
        parentId: page.parentId,
        slug: page.slug,
        title: page.title,
        action: 'deleted',
      }),
    )
  }
  const deletePage = orm
    .update(schema.wikiPages)
    .set({
      deletedAt: now,
      trashBatchId: yield* wikiWriteUuid,
      version: sql`${schema.wikiPages.version} + 1`,
    })
    .where(eq(schema.wikiPages.id, page.id))
  yield* Effect.promise(async () => deletePage)
  yield* Effect.promise(async () =>
    recordActivity(ctx, { entityType: 'wiki_page', entityId: page.id, action: 'deleted', diff: deleteDiffBase }),
  )
  return fieldsInOrder([
    ['ok', true],
    ['deletedCount', SINGLE_WIKI_PAGE_DELETED],
    ['linkedByCount', linkedByCount],
  ])
})

export const deleteWikiPage = Effect.fn('deleteWikiPage')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
  options?: unknown,
): Effect.fn.Return<{ ok: boolean; deletedCount: number; linkedByCount: number }, unknown, SecureRandom.SecureRandom> {
  const idCheck = IdSchema.safeParse(idOrSlug)
  if (!idCheck.success) {
    const { formErrors } = flattenError(idCheck.error)
    return yield* Effect.fail(new ValidationError(validationIssues(formErrors)))
  }
  const parsedOptions = DeleteWikiPageOptionsSchema.safeParse(options ?? undefined)
  if (!parsedOptions.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsedOptions.error)))
  }
  const cascade = parsedOptions.data?.cascade === true

  const orm = drizzle(ctx.db, { schema })
  const resolved = yield* Effect.promise(async () => resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId))
  const page = fieldsInOrder([
    ['id', resolved.id],
    ['slug', resolved.slug],
    ['title', resolved.title],
    ['projectId', resolved.projectId],
    ['parentId', resolved.parentId],
    ['isTemplate', resolved.isTemplate],
  ])

  yield* Effect.promise(async () => requireWikiDelete(ctx, page.projectId))

  const now = currentEpochSeconds()
  /*
   * PROJ-493 (R11)/PROJ-496: slug/title/projectId are captured here (not re-read off
   * the row later) so list_wiki_changes can still report what a "deleted" event was
   * about even after the page drops out of every deleted_at IS NULL read path, and
   * still enforce the workspace-scoping/project-visibility invariant for it — see
   * wiki-watchers.ts#extractDeletedPageInfo.
   */
  const deleteDiffBase = fieldsInOrder([
    ['slug', page.slug],
    ['title', page.title],
    ['projectId', page.projectId ?? undefined],
  ])

  if (cascade) {
    return yield* trashWikiSubtree(ctx, orm, { page, now, deleteDiffBase })
  }

  return yield* trashSingleWikiPage(ctx, orm, { page, now, deleteDiffBase })
}, Effect.uninterruptible)
