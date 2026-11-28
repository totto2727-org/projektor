import { and, eq, inArray, sql } from 'drizzle-orm'
import { String, Array, Predicate, Effect } from 'effect'
import { flattenError } from 'zod'

import { IdSchema } from '#contracts/inputs/common.ts'
import { ListWikiTrashInputSchema } from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { wikiPagePath } from '#contracts/urls.ts'
import { drizzle, schema } from '#db'
import * as wikiData from '#services/wiki.ts'

import { hasProjectAccess } from './access.ts'
import { recordActivity } from './activity.ts'
import { NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { inChunks, selectInChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { buildResolveIncomingLinksStatement, healTitleFolds } from './wiki-links.ts'
import { wikiReadVisibility } from './wiki-page-read.ts'
import type { resolvePageByIdOrSlug } from './wiki-page-resolve.ts'
import { collectDescendantIds, requireWikiDelete, WIKI_TRASH_RETENTION_SECONDS } from './wiki-page-trash-shared.ts'
import { assertSlugAvailable } from './wiki-page-validation.ts'
import { notifyCascadeDescendantWatchers, notifyWikiWatchers } from './wiki-watchers.ts'

interface RestoredWikiPage {
  ok: true
  id: string
  slug: string
  url: string
  restoredCount: number
}

type WikiTrashItem = Effect.Success<ReturnType<typeof wikiData.listWikiTrash>>[number] & { purgeAfter: number }

/*
 * PROJ-496 (R14): undelete a trashed page. Takes an ID only (not a slug) — a slug is
 * only unique among LIVE pages (0051_wiki_trash.sql's partial index), so more than one
 * trashed page can carry the same now-recycled slug; an id is the only unambiguous
 * reference once a page is in the trash. Same permission as deleteWikiPage (reversing a
 * delete needs the same authority as performing one).
 *
 * Design decisions (see PR description for the full reasoning):
 *   - Parent's trash state is NOT checked. Undeleting a page whose parent is still
 *     trashed (or was cascade-trashed alongside it) is allowed; the page shows up as a
 *     root in list/tree views until its parent is also undeleted — the same "orphan"
 *     rendering getWikiTree already does for any page whose parent isn't in the current
 *     result set (map.has() check), so this needs no special-casing there.
 *   - Slug reuse: every page in the restore batch (root AND every descendant) has its
 *     slug re-checked against LIVE pages only (assertSlugAvailable, which now filters
 *     deleted_at IS NULL) and rejected with a structured ConflictError naming the
 *     colliding slug if a new page has since taken it — the caller must rename the new
 *     page (or the page being undeleted, via update_wiki_page, which isn't possible
 *     until it's live again) to resolve the collision. No partial restore happens: the
 *     whole batch is checked before any row is updated.
 */
const assertRestoreSlugsAvailable = async function assertRestoreSlugsAvailable(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle<typeof schema>>,
  { page, descendants }: { page: { id: string; slug: string }; descendants: { id: string; slug: string }[] },
): Promise<void> {
  await assertSlugAvailable(orm, ctx.workspaceId, { slug: page.slug, excludePageId: page.id })
  // oxlint-disable-next-line rules/no-for-loops -- Check descendant slugs in order before starting any restore writes.
  for (const descendant of descendants) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Stop at the first slug conflict before checking another descendant or restoring the batch.
    await assertSlugAvailable(orm, ctx.workspaceId, { slug: descendant.slug, excludePageId: descendant.id })
  }
}

const finalizeWikiPageRestore = async function finalizeWikiPageRestore(
  ctx: ServiceCtx,
  {
    page,
    descendantRows,
    restoredCount,
  }: {
    page: Pick<
      Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
      'id' | 'slug' | 'title' | 'projectId' | 'parentId' | 'isTemplate'
    >
    descendantRows: { id: string; slug: string; title: string; isTemplate: boolean }[]
    restoredCount: number
  },
): Promise<void> {
  await recordActivity(ctx, {
    entityType: 'wiki_page',
    entityId: page.id,
    action: 'updated',
    diff: fieldsInOrder([
      ['restored', true],
      ['slug', page.slug],
      ['title', page.title],
      ['projectId', page.projectId],
      ['restoredCount', restoredCount],
    ]),
  })
  if (!page.isTemplate) {
    await notifyWikiWatchers(ctx, {
      pageId: page.id,
      parentId: page.parentId,
      slug: page.slug,
      title: page.title,
      action: 'updated',
    })
  }
  /*
   * PROJ-496 follow-up: mirrors deleteWikiPage's cascade branch notifying descendant
   * watchers on trash — without this, someone watching a descendant directly hears
   * about the delete but never a matching "restored" event on cascade undelete.
   */
  if (Array.isArrayNonEmpty(descendantRows)) {
    await notifyCascadeDescendantWatchers(ctx, descendantRows, 'updated')
  }
}

const loadTrashedWikiPage = async function loadTrashedWikiPage(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle<typeof schema>>,
  id: string,
): Promise<
  Pick<
    typeof schema.wikiPages.$inferSelect,
    'id' | 'slug' | 'title' | 'projectId' | 'parentId' | 'isTemplate' | 'deletedAt' | 'trashBatchId'
  >
> {
  const page = await orm
    .select(
      fieldsInOrder([
        ['id', schema.wikiPages.id],
        ['slug', schema.wikiPages.slug],
        ['title', schema.wikiPages.title],
        ['projectId', schema.wikiPages.projectId],
        ['parentId', schema.wikiPages.parentId],
        ['isTemplate', schema.wikiPages.isTemplate],
        ['deletedAt', schema.wikiPages.deletedAt],
        ['trashBatchId', schema.wikiPages.trashBatchId],
      ]),
    )
    .from(schema.wikiPages)
    .where(and(eq(schema.wikiPages.id, id), eq(schema.wikiPages.workspaceId, ctx.workspaceId)))
    .get()
  if (!page) {
    throw new NotFoundError('Wiki page not found')
  }
  if (Predicate.isNullish(page.deletedAt)) {
    throw new ValidationError(validationIssues(['Page is not in the trash'], {}))
  }

  return page
}

const resolveRestoredWikiLinks = async function resolveRestoredWikiLinks(
  ctx: ServiceCtx,
  page: { id: string; title: string; slug: string },
  descendantRows: { id: string; title: string; slug: string }[],
): Promise<void> {
  /*
   * PROJ-814: every restored page (root and cascade-restored descendants) can be the
   * target other pages' still-unresolved links were waiting on — re-resolve for each.
   */
  // PROJ-818
  await healTitleFolds(ctx)
  await ctx.db.batch([
    buildResolveIncomingLinksStatement(
      ctx,
      fieldsInOrder([
        ['id', page.id],
        ['title', page.title],
        ['slug', page.slug],
      ]),
    ),
    ...descendantRows.map((descendant) =>
      buildResolveIncomingLinksStatement(
        ctx,
        fieldsInOrder([
          ['id', descendant.id],
          ['title', descendant.title],
          ['slug', descendant.slug],
        ]),
      ),
    ),
  ])
}

export const undeleteWikiPage = async function undeleteWikiPage(
  ctx: ServiceCtx,
  id: string,
): Promise<RestoredWikiPage> {
  const idCheck = IdSchema.safeParse(id)
  if (!idCheck.success) {
    throw new ValidationError(validationIssues(flattenError(idCheck.error).formErrors, {}))
  }

  const orm = drizzle(ctx.db, { schema })
  const page = await loadTrashedWikiPage(ctx, orm, id)

  await requireWikiDelete(ctx, page.projectId)

  /*
   * PROJ-496 follow-up: restore the whole cascade-trashed subtree, not just the root —
   * a page trashed via deleteWikiPage's cascade branch stamps every descendant with the
   * same trash_batch_id, so walking descendants that share that exact id recovers
   * exactly the batch that was trashed together (see collectDescendantIds).
   * Independently-trashed descendants (a different batch id) are left alone.
   */
  const descendantIds = await collectDescendantIds(
    ctx.db,
    page.id,
    fieldsInOrder([
      ['kind', 'trashBatch'],
      ['workspaceId', ctx.workspaceId],
      ['trashBatchId', page.trashBatchId],
    ]),
  )
  const allIds = [page.id, ...descendantIds]

  const descendantRows = Array.isArrayNonEmpty(descendantIds)
    ? await selectInChunks(orm, descendantIds, (chunk) =>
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
      )
    : []

  /*
   * PROJ-496 follow-up: every id in the cascade batch must clear the slug check, not
   * just the root — the partial-unique slug index only enforces uniqueness among LIVE
   * pages, so a descendant's slug can have been taken by an unrelated new page while
   * the whole subtree sat in the trash. Checking only the root let that case fall
   * through to a raw SQLite constraint violation on the batch UPDATE below (a 500)
   * instead of the structured ConflictError the design here promises.
   */
  await assertRestoreSlugsAvailable(ctx, orm, { page, descendants: descendantRows })

  const now = currentEpochSeconds()
  await inChunks(allIds, async (chunk) => {
    await orm
      .update(schema.wikiPages)
      .set({
        // oxlint-disable-next-line unicorn/no-null -- Restoring the page clears its stored trash markers.
        deletedAt: null,
        // oxlint-disable-next-line unicorn/no-null -- Restoring the page clears its stored trash markers.
        trashBatchId: null,
        updatedAt: now,
        updatedById: ctx.userId,
        version: sql`${schema.wikiPages.version} + 1`,
      })
      .where(inArray(schema.wikiPages.id, chunk))
    return []
  })

  await resolveRestoredWikiLinks(ctx, page, descendantRows)

  /*
   * PROJ-496: recorded as "updated" (not a new activity/notification action) so it
   * slots into the existing typed action union (recordActivity, WikiChangeEvent,
   * notifyWikiWatchers) rather than widening it repo-wide for a single edge case — a
   * restore genuinely IS "this page changed state and is worth telling watchers about",
   * which is exactly what an "updated" event already means to every consumer.
   */
  await finalizeWikiPageRestore(ctx, { page, descendantRows, restoredCount: allIds.length })

  return fieldsInOrder([
    ['ok', true],
    ['id', page.id],
    ['slug', page.slug],
    ['url', wikiPagePath(page.slug)],
    ['restoredCount', allIds.length],
  ])
}

const MISSING_DELETION_TIMESTAMP = 0

/*
 * PROJ-496 (R14): trash listing, scoped the same way listWikiPages is — a project-scoped
 * trashed page is only listed for callers who could see that project (workspace admins
 * see everything).
 */
export const listWikiTrash = Effect.fn('listWikiTrash')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<WikiTrashItem[], unknown> {
  const parsed = ListWikiTrashInputSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { projectId } = parsed.data

  if (
    Predicate.isNotNullish(projectId) &&
    String.isNonEmpty(projectId) &&
    !(yield* Effect.promise(async () => hasProjectAccess(ctx, projectId)))
  ) {
    return []
  }

  const rows = yield* wikiData.listWikiTrash(ctx.db, ctx.workspaceId, {
    ...parsed.data,
    visibility: Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId) ? undefined : wikiReadVisibility(ctx),
  })
  return rows.map((row) =>
    Object.assign(row, {
      // PROJ-496: purge is due 30 days after deletedAt — surfaced so a UI/agent can show
      // "N days left" without re-deriving the retention constant.
      purgeAfter: (row.deleted_at ?? MISSING_DELETION_TIMESTAMP) + WIKI_TRASH_RETENTION_SECONDS,
    }),
  )
})
