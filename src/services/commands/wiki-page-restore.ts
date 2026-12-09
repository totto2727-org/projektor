import { Array, Effect, Predicate, Schema, String, identity } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeEffectWith, decodeEntityId, decodeOptionalEffectWith } from '#contracts/inputs/common.ts'
import { ListWikiTrashInputSchema } from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { wikiPagePath } from '#contracts/urls.ts'
import { SQLITE_TRUE } from '#db'
import * as wikiData from '#services/wiki.ts'

import { hasProjectAccess } from './access.ts'
import { insertActivity } from './activity.ts'
import { NotFoundError, ValidationError, validationIssues } from './errors.ts'
import findWikiPageForRestoreQuery from './sql/find-wiki-page-for-restore.sql'
import listWikiDescendantsMetaQuery from './sql/list-wiki-descendants-meta.sql'
import restoreWikiPagesByIdsQuery from './sql/restore-wiki-pages-by-ids.sql'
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

const assertRestoreSlugsAvailable = async function assertRestoreSlugsAvailable(
  ctx: ServiceCtx,
  { page, descendants }: { page: { id: string; slug: string }; descendants: { id: string; slug: string }[] },
): Promise<void> {
  await assertSlugAvailable(ctx.db, ctx.workspaceId, { slug: page.slug, excludePageId: page.id })
  await globalThis.Array.fromAsync(descendants, async ({ id, slug }) =>
    assertSlugAvailable(ctx.db, ctx.workspaceId, { slug, excludePageId: id }),
  )
}

const finalizeWikiPageRestore = Effect.fn('finalizeWikiPageRestore')(function* (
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
): Effect.fn.Return<void, never, SecureRandom.SecureRandom> {
  yield* insertActivity(ctx, {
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
    yield* notifyWikiWatchers(ctx, {
      pageId: page.id,
      parentId: page.parentId,
      slug: page.slug,
      title: page.title,
      action: 'updated',
    })
  }
  if (Array.isArrayNonEmpty(descendantRows)) {
    yield* notifyCascadeDescendantWatchers(ctx, descendantRows, 'updated')
  }
})

interface TrashedWikiPage {
  id: string
  slug: string
  title: string
  projectId: string | null
  parentId: string | null
  isTemplate: boolean
  deletedAt: number | null
  trashBatchId: string | null
}

const loadTrashedWikiPage = async function loadTrashedWikiPage(ctx: ServiceCtx, id: string): Promise<TrashedWikiPage> {
  const row = await findWikiPageForRestoreQuery.run(ctx.db, { id, workspaceId: ctx.workspaceId })
  if (!row) {
    throw new NotFoundError('Wiki page not found')
  }
  if (Predicate.isNullish(row.deletedAt)) {
    throw new ValidationError(validationIssues(['Page is not in the trash']))
  }

  return {
    deletedAt: row.deletedAt,
    id: row.id,
    isTemplate: row.isTemplate === SQLITE_TRUE,
    parentId: row.parentId,
    projectId: row.projectId,
    slug: row.slug,
    title: row.title,
    trashBatchId: row.trashBatchId,
  }
}

const resolveRestoredWikiLinks = async function resolveRestoredWikiLinks(
  ctx: ServiceCtx,
  page: { id: string; title: string; slug: string },
  descendantRows: { id: string; title: string; slug: string }[],
): Promise<void> {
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

const restoreWikiPageSubtree = Effect.fn('restoreWikiPageSubtree')(function* (
  ctx: ServiceCtx,
  id: string,
): Effect.fn.Return<RestoredWikiPage, unknown, SecureRandom.SecureRandom> {
  const page = yield* Effect.tryPromise({ catch: identity, try: async () => loadTrashedWikiPage(ctx, id) })
  yield* requireWikiDelete(ctx, page.projectId)
  const descendantIds = yield* Effect.promise(async () =>
    collectDescendantIds(
      ctx.db,
      page.id,
      fieldsInOrder([
        ['kind', 'trashBatch'],
        ['workspaceId', ctx.workspaceId],
        ['trashBatchId', page.trashBatchId],
      ]),
    ),
  )
  const allIds = [page.id, ...descendantIds]
  const rawDescendants = Array.isArrayNonEmpty(descendantIds)
    ? yield* Effect.promise(async () =>
        listWikiDescendantsMetaQuery.run(ctx.db, {
          pageIdsJson: JSON.stringify(descendantIds),
          workspaceId: ctx.workspaceId,
        }),
      )
    : []
  const descendantRows = rawDescendants.map((row) => ({
    id: row.id,
    isTemplate: row.isTemplate === SQLITE_TRUE,
    slug: row.slug,
    title: row.title,
  }))
  yield* Effect.tryPromise({
    catch: identity,
    try: async () => assertRestoreSlugsAvailable(ctx, { page, descendants: descendantRows }),
  })
  yield* Effect.promise(async () =>
    restoreWikiPagesByIdsQuery.run(ctx.db, {
      pageIdsJson: JSON.stringify(allIds),
      updatedAt: currentEpochSeconds(),
      updatedById: ctx.userId,
    }),
  )
  yield* Effect.promise(async () => resolveRestoredWikiLinks(ctx, page, descendantRows))
  yield* finalizeWikiPageRestore(ctx, { page, descendantRows, restoredCount: allIds.length })
  return fieldsInOrder([
    ['ok', true],
    ['id', page.id],
    ['slug', page.slug],
    ['url', wikiPagePath(page.slug)],
    ['restoredCount', allIds.length],
  ])
})

const decodeListWikiTrash = Schema.decodeUnknownResult(ListWikiTrashInputSchema)

export const undeleteWikiPage = Effect.fn('undeleteWikiPage')(function* (
  ctx: ServiceCtx,
  id: string,
): Effect.fn.Return<RestoredWikiPage, unknown, SecureRandom.SecureRandom> {
  yield* decodeEffectWith(decodeEntityId, id)

  return yield* restoreWikiPageSubtree(ctx, id)
})

const MISSING_DELETION_TIMESTAMP = 0

export const listWikiTrash = Effect.fn('listWikiTrash')(function* (
  ctx: ServiceCtx,
  input?: unknown,
): Effect.fn.Return<WikiTrashItem[], unknown> {
  const data = yield* decodeOptionalEffectWith(decodeListWikiTrash, input)
  const { projectId } = data

  if (Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId) && !(yield* hasProjectAccess(ctx, projectId))) {
    return []
  }

  const rows = yield* wikiData.listWikiTrash(ctx.db, ctx.workspaceId, {
    ...data,
    visibility: Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId) ? undefined : wikiReadVisibility(ctx),
  })
  return rows.map((row) =>
    Object.assign(row, {
      purgeAfter: (row.deleted_at ?? MISSING_DELETION_TIMESTAMP) + WIKI_TRASH_RETENTION_SECONDS,
    }),
  )
})
