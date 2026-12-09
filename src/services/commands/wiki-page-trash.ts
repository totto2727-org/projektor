import { Array, Effect, Schema, identity } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeEffectWith, decodeEntityId, decodeOptionalEffectWith } from '#contracts/inputs/common.ts'
import { DeleteWikiPageOptionsSchema } from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { SQLITE_TRUE } from '#db'
import { d1Commands, sqlNullable } from '#db/reylo.ts'

import { recordActivity } from './activity.ts'
import listWikiDescendantsMetaQuery from './sql/list-wiki-descendants-meta.sql'
import reparentLiveChildrenOfPageQuery from './sql/reparent-live-children-of-page.sql'
import trashSingleWikiPageQuery from './sql/trash-single-wiki-page.sql'
import trashWikiPagesByIdsQuery from './sql/trash-wiki-pages-by-ids.sql'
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

const MAX_DELETED_PAGE_IDS = 500
const PREFIX_START_INDEX = 0
const SINGLE_WIKI_PAGE_DELETED = 1

const trashWikiSubtree = Effect.fn('trashWikiSubtree')(function* (
  ctx: ServiceCtx,
  { page, now, deleteDiffBase }: WikiTrashTarget,
): Effect.fn.Return<{ ok: boolean; deletedCount: number; linkedByCount: number }, unknown, SecureRandom.SecureRandom> {
  const descendantIds = yield* Effect.promise(async () =>
    collectDescendantIds(ctx.db, page.id, { kind: 'live', workspaceId: ctx.workspaceId }),
  )
  const allIds = [page.id, ...descendantIds]
  const trashBatchId = yield* wikiWriteUuid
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
  const commands = d1Commands(ctx.db)
  if (Array.isArrayNonEmpty(descendantIds)) {
    const rows = yield* commands.run(listWikiDescendantsMetaQuery, {
      pageIdsJson: JSON.stringify(descendantIds),
      workspaceId: ctx.workspaceId,
    })
    const descendants = rows.map((row) => ({
      id: row.id,
      isTemplate: row.isTemplate === SQLITE_TRUE,
      slug: row.slug,
      title: row.title,
    }))
    yield* Effect.promise(async () => notifyCascadeDescendantWatchers(ctx, descendants))
  }
  yield* commands.run(trashWikiPagesByIdsQuery, {
    deletedAt: now,
    pageIdsJson: JSON.stringify(allIds),
    trashBatchId,
  })
  yield* Effect.promise(async () =>
    recordActivity(ctx, {
      entityType: 'wiki_page',
      entityId: page.id,
      action: 'deleted',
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
  { page, now, deleteDiffBase }: WikiTrashTarget,
): Effect.fn.Return<{ ok: boolean; deletedCount: number; linkedByCount: number }, unknown, SecureRandom.SecureRandom> {
  const commands = d1Commands(ctx.db)
  yield* commands.run(reparentLiveChildrenOfPageQuery, {
    oldParentId: page.id,
    parentId: sqlNullable(page.parentId),
  })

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
  yield* commands.run(trashSingleWikiPageQuery, {
    deletedAt: now,
    id: page.id,
    trashBatchId: yield* wikiWriteUuid,
  })
  yield* Effect.promise(async () =>
    recordActivity(ctx, { entityType: 'wiki_page', entityId: page.id, action: 'deleted', diff: deleteDiffBase }),
  )
  return fieldsInOrder([
    ['ok', true],
    ['deletedCount', SINGLE_WIKI_PAGE_DELETED],
    ['linkedByCount', linkedByCount],
  ])
})

const decodeDeleteWikiPageOptions = Schema.decodeUnknownResult(DeleteWikiPageOptionsSchema)

export const deleteWikiPage = Effect.fn('deleteWikiPage')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
  options?: unknown,
): Effect.fn.Return<{ ok: boolean; deletedCount: number; linkedByCount: number }, unknown, SecureRandom.SecureRandom> {
  yield* decodeEffectWith(decodeEntityId, idOrSlug)
  const parsedOptions = yield* decodeOptionalEffectWith(decodeDeleteWikiPageOptions, options)
  const cascade = parsedOptions.cascade === true

  const resolved = yield* Effect.tryPromise({
    catch: identity,
    try: async () => resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId),
  })
  const page = fieldsInOrder([
    ['id', resolved.id],
    ['slug', resolved.slug],
    ['title', resolved.title],
    ['projectId', resolved.projectId],
    ['parentId', resolved.parentId],
    ['isTemplate', resolved.isTemplate],
  ])

  yield* Effect.tryPromise({ catch: identity, try: async () => requireWikiDelete(ctx, page.projectId) })

  const now = currentEpochSeconds()
  const deleteDiffBase = fieldsInOrder([
    ['slug', page.slug],
    ['title', page.title],
    ['projectId', page.projectId ?? undefined],
  ])

  if (cascade) {
    return yield* trashWikiSubtree(ctx, { page, now, deleteDiffBase })
  }

  return yield* trashSingleWikiPage(ctx, { page, now, deleteDiffBase })
}, Effect.uninterruptible)
