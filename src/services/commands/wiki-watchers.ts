import { Array, Effect, Iterable, Number, Predicate, Schema } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { decodeEffectWith, decodeOptionalEffectWith } from '#contracts/inputs/common.ts'
import {
  ListWikiChangesInputSchema,
  ListWikiNotificationsInputSchema,
  MarkWikiNotificationsReadInputSchema,
  WatchWikiPageInputSchema,
} from '#contracts/inputs/wiki.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { wikiPagePath, withWikiPageUrl } from '#contracts/urls.ts'
import { SQLITE_FALSE, SQLITE_TRUE } from '#db'
import { d1Commands, sqlNullable } from '#db/reylo.ts'

import { assertProjectAccess, usersWithProjectReadAccess } from './access.ts'
import { NotFoundError } from './errors.ts'
import deleteWikiWatcherQuery from './sql/delete-wiki-watcher.sql'
import deleteWikiWatchersForPagesQuery from './sql/delete-wiki-watchers-for-pages.sql'
import findWikiPageByIdOrSlugQuery from './sql/find-wiki-page-by-id-or-slug.sql'
import findWikiPageByRedirectSlugQuery from './sql/find-wiki-page-by-redirect-slug.sql'
import listDescendantWikiWatchersQuery from './sql/list-descendant-wiki-watchers.sql'
import listMatchingWikiWatchersQuery from './sql/list-matching-wiki-watchers.sql'
import listUnreadWikiNotificationsQuery from './sql/list-unread-wiki-notifications.sql'
import listWikiNotificationsQuery from './sql/list-wiki-notifications.sql'
import listWikiPageProjectsByIdsQuery from './sql/list-wiki-page-projects-by-ids.sql'
import listWikiWatchesWithPagesQuery from './sql/list-wiki-watches-with-pages.sql'
import markAllWikiNotificationsReadQuery from './sql/mark-all-wiki-notifications-read.sql'
import markWikiNotificationsReadByIdsQuery from './sql/mark-wiki-notifications-read-by-ids.sql'
import upsertWikiWatcherQuery from './sql/upsert-wiki-watcher.sql'
import type { ServiceCtx } from './types.ts'
import { listValidatedWikiChanges } from './wiki-changes.ts'
import { WIKI_MAX_NESTING_DEPTH } from './wiki-lookup.ts'

const resolveWatchTarget = Effect.fn('resolveWatchTarget')(function* (ctx: ServiceCtx, idOrSlug: string) {
  const commands = d1Commands(ctx.db)
  const direct = yield* commands.run(findWikiPageByIdOrSlugQuery, { idOrSlug, workspaceId: ctx.workspaceId })
  const page =
    direct ??
    (yield* commands.run(findWikiPageByRedirectSlugQuery, {
      oldSlug: idOrSlug,
      pageWorkspaceId: ctx.workspaceId,
      redirectWorkspaceId: ctx.workspaceId,
    }))
  if (!page) {
    return yield* Effect.fail(new NotFoundError('Wiki page not found'))
  }

  if (Predicate.isNotNullish(page.projectId)) {
    yield* assertProjectAccess(ctx, page.projectId, {
      mode: 'read',
      notFoundMessage: 'Wiki page not found',
      projectLoadedFromWorkspaceRow: true,
    })
  }
  return page
})

const decodeWatchWikiPage = Schema.decodeUnknownResult(WatchWikiPageInputSchema)
const decodeListWikiNotifications = Schema.decodeUnknownResult(ListWikiNotificationsInputSchema)
const decodeMarkWikiNotificationsRead = Schema.decodeUnknownResult(MarkWikiNotificationsReadInputSchema)
const decodeListWikiChanges = Schema.decodeUnknownResult(ListWikiChangesInputSchema)

export const watchWikiPage = Effect.fn('watchWikiPage')(function* (ctx: ServiceCtx, idOrSlug: string, input: unknown) {
  const parsed = yield* decodeOptionalEffectWith(decodeWatchWikiPage, input)
  const subtree = parsed.subtree === true
  const page = yield* resolveWatchTarget(ctx, idOrSlug)

  const now = currentEpochSeconds()
  const cryptoService = yield* SecureRandom.SecureRandom
  yield* d1Commands(ctx.db).run(upsertWikiWatcherQuery, {
    createdAt: now,
    id: yield* cryptoService.uuidV4(),
    pageId: page.id,
    subtree: subtree ? SQLITE_TRUE : SQLITE_FALSE,
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
  })

  return { ok: true, pageId: page.id, subtree, url: wikiPagePath(page.slug) }
})

export const unwatchWikiPage = Effect.fn('unwatchWikiPage')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  const page = yield* resolveWatchTarget(ctx, idOrSlug)
  yield* d1Commands(ctx.db).run(deleteWikiWatcherQuery, {
    pageId: page.id,
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
  })
  return { ok: true }
})

interface WikiWatchResult {
  id: string
  pageId: string
  subtree: boolean
  createdAt: number
  slug: string
  title: string
  url: string
}

export const listWikiWatches = Effect.fn('listWikiWatches')(function* (
  ctx: ServiceCtx,
): Effect.fn.Return<WikiWatchResult[], unknown> {
  const rows = yield* d1Commands(ctx.db).run(listWikiWatchesWithPagesQuery, {
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
  })

  return rows.map((row) =>
    withWikiPageUrl({
      createdAt: row.createdAt,
      id: row.id,
      pageId: row.pageId,
      slug: row.slug,
      subtree: row.subtree === SQLITE_TRUE,
      title: row.title,
    }),
  )
})

type WikiPageChange = Readonly<{
  pageId: string
  parentId: string | null | undefined
  slug: string
  title: string
  action: 'created' | 'updated' | 'deleted'
}>

const resolveAncestorChain = async function resolveAncestorChain(
  ctx: ServiceCtx,
  page: Pick<WikiPageChange, 'pageId' | 'parentId'>,
): Promise<string[]> {
  const chain = [page.pageId]
  const visitParent = async (cur: string | null | undefined): Promise<void> => {
    if (!isNonEmptyText(cur) || chain.length > Number.increment(WIKI_MAX_NESTING_DEPTH)) {
      return
    }
    chain.push(cur)
    const row = await ctx.db
      .prepare('SELECT parent_id FROM wiki_pages WHERE id = ? AND workspace_id = ?')
      .bind(cur, ctx.workspaceId)
      .first<{ parent_id: string | null }>()
    await visitParent(row?.parent_id)
  }
  await visitParent(page.parentId)
  return chain
}

const ACTION_LABEL: Record<'created' | 'updated' | 'deleted', string> = {
  created: 'Created',
  deleted: 'Deleted',
  updated: 'Updated',
}

const filterRecipientsWithAccess = Effect.fn('filterRecipientsWithAccess')(function* <
  E extends { userId: string; pageId: string },
>(ctx: ServiceCtx, entries: E[]): Effect.fn.Return<E[]> {
  const pageIds = [...new Set(entries.map((entry) => entry.pageId))]
  if (Array.isArrayEmpty(pageIds)) {
    return []
  }
  const pages = yield* d1Commands(ctx.db).run(listWikiPageProjectsByIdsQuery, {
    pageIdsJson: JSON.stringify(pageIds),
    workspaceId: ctx.workspaceId,
  })
  const projectOf = new Map(pages.map(({ id, projectId }) => [id, projectId ?? undefined]))

  const usersByProject = new Map<string | undefined, Set<string>>()
  Iterable.forEach(entries, (entry) => {
    if (!projectOf.has(entry.pageId)) {
      return
    }
    const projectId = projectOf.get(entry.pageId)
    const users = usersByProject.get(projectId) ?? new Set<string>()
    users.add(entry.userId)
    usersByProject.set(projectId, users)
  })
  const allowedPairs = yield* Effect.forEach(usersByProject, ([projectId, users]) =>
    Effect.map(usersWithProjectReadAccess(ctx, projectId, [...users]), (allowed) => [projectId, allowed] as const),
  )
  const allowedByProject = new Map(allowedPairs)

  return entries.filter((entry) => {
    if (!projectOf.has(entry.pageId)) {
      return false
    }
    return allowedByProject.get(projectOf.get(entry.pageId))?.has(entry.userId) ?? false
  })
})

const insertNotifications = Effect.fn('insertNotifications')(function* (
  ctx: ServiceCtx,
  entries: {
    userId: string
    pageId: string
    slug: string
    title: string
    action: 'created' | 'updated' | 'deleted'
  }[],
): Effect.fn.Return<void, never, SecureRandom.SecureRandom> {
  if (Array.isReadonlyArrayEmpty(entries)) {
    return
  }
  const deliverable = yield* filterRecipientsWithAccess(ctx, entries)
  if (Array.isArrayEmpty(deliverable)) {
    return
  }
  const now = currentEpochSeconds()
  const cryptoService = yield* SecureRandom.SecureRandom
  const values = yield* Effect.forEach(deliverable, (delivery) =>
    Effect.map(cryptoService.uuidV4(), (id) => ({
      action: delivery.action,
      actorId: ctx.userId,
      createdAt: now,
      id,
      pageId: delivery.pageId,
      pageSlug: delivery.slug,
      pageTitle: delivery.title,
      summary: `${ACTION_LABEL[delivery.action]}: ${delivery.title}`,
      userId: delivery.userId,
      workspaceId: ctx.workspaceId,
    })),
  )

  // 10 cols/row x 8 rows = 80 params (< 100 D1 bind cap).
  const NOTIFICATION_INSERT_CHUNK_SIZE = 8
  yield* Effect.forEach(
    Iterable.chunksOf(values, NOTIFICATION_INSERT_CHUNK_SIZE),
    (batch) => {
      const placeholders = batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')
      const params = batch.flatMap((row) => [
        row.id,
        row.workspaceId,
        row.userId,
        row.pageId,
        row.pageSlug,
        row.pageTitle,
        row.action,
        sqlNullable(row.actorId),
        row.summary,
        row.createdAt,
      ])
      return d1Commands(ctx.db).runDynamic({
        params,
        sql: `INSERT INTO wiki_notifications (id, workspace_id, user_id, page_id, page_slug, page_title, action, actor_id, summary, created_at) VALUES ${placeholders}`,
      })
    },
    { discard: true },
  )
})

export const notifyWikiWatchers = Effect.fn('notifyWikiWatchers')(function* (
  ctx: ServiceCtx,
  opts: WikiPageChange,
): Effect.fn.Return<void, never, SecureRandom.SecureRandom> {
  const ancestorIds = yield* Effect.promise(async () => resolveAncestorChain(ctx, opts))
  const rows = yield* d1Commands(ctx.db).run(listMatchingWikiWatchersQuery, {
    ancestorIdsJson: JSON.stringify(ancestorIds),
    pageId: opts.pageId,
    workspaceId: ctx.workspaceId,
  })

  const userIds = [...new Set(rows.map((row) => row.userId))].filter((id) => id !== ctx.userId)
  if (Array.isArrayEmpty(userIds)) {
    return
  }

  yield* insertNotifications(
    ctx,
    userIds.map((userId) => ({
      userId,
      pageId: opts.pageId,
      slug: opts.slug,
      title: opts.title,
      action: opts.action,
    })),
  )
})

export const notifyCascadeDescendantWatchers = Effect.fn('notifyCascadeDescendantWatchers')(function* (
  ctx: ServiceCtx,
  descendants: { id: string; slug: string; title: string; isTemplate: boolean }[],
  action: 'created' | 'updated' | 'deleted' = 'deleted',
): Effect.fn.Return<void, never, SecureRandom.SecureRandom> {
  const pages = descendants.filter((page) => !page.isTemplate)
  if (Array.isArrayEmpty(pages)) {
    return
  }

  const rows = yield* d1Commands(ctx.db).run(listDescendantWikiWatchersQuery, {
    pageIdsJson: JSON.stringify(pages.map((page) => page.id)),
    workspaceId: ctx.workspaceId,
  })

  const byId = new Map(pages.map((page) => [page.id, page]))
  const entries = rows
    .filter((row) => row.userId !== ctx.userId)
    .flatMap((row) => {
      const page = byId.get(row.pageId)
      if (!page) {
        return []
      }
      return [
        {
          userId: row.userId,
          pageId: page.id,
          slug: page.slug,
          title: page.title,
          action,
        },
      ]
    })

  yield* insertNotifications(ctx, entries)
})

export const deleteWikiWatchersForPages = async function deleteWikiWatchersForPages(
  ctx: ServiceCtx,
  pageIds: string[],
): Promise<void> {
  if (Array.isArrayEmpty(pageIds)) {
    return
  }
  await deleteWikiWatchersForPagesQuery.run(ctx.db, {
    pageIdsJson: JSON.stringify(pageIds),
    workspaceId: ctx.workspaceId,
  })
}

interface WikiNotificationResult {
  id: string
  action: string
  createdAt: number
  slug: string
  title: string
  url: string
  pageId?: string
  actorId?: string
  summary?: string
  readAt?: number
}

export const listWikiNotifications = Effect.fn('listWikiNotifications')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<WikiNotificationResult[], unknown> {
  const { unreadOnly, limit, offset } = yield* decodeEffectWith(decodeListWikiNotifications, input)

  const commands = d1Commands(ctx.db)
  const params = { limit, offset, userId: ctx.userId, workspaceId: ctx.workspaceId }
  const rows = unreadOnly
    ? yield* commands.run(listUnreadWikiNotificationsQuery, params)
    : yield* commands.run(listWikiNotificationsQuery, params)

  return rows.map((row) =>
    withWikiPageUrl({
      action: row.action,
      actorId: row.actorId ?? undefined,
      createdAt: row.createdAt,
      id: row.id,
      pageId: row.pageId,
      readAt: row.readAt ?? undefined,
      slug: row.slug,
      summary: row.summary,
      title: row.title,
    }),
  )
})

export const markWikiNotificationsRead = Effect.fn('markWikiNotificationsRead')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  const selection = yield* decodeOptionalEffectWith(decodeMarkWikiNotificationsRead, input)

  const commands = d1Commands(ctx.db)
  const now = currentEpochSeconds()
  if (selection.kind === 'ids') {
    const ids = [...selection.ids]
    if (Array.isArrayNonEmpty(ids)) {
      yield* commands.run(markWikiNotificationsReadByIdsQuery, {
        idsJson: JSON.stringify(ids),
        readAt: now,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      })
    }
  } else {
    yield* commands.run(markAllWikiNotificationsReadQuery, {
      readAt: now,
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
    })
  }

  return { ok: true }
})

export const listWikiChanges = Effect.fn('listWikiChanges')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<Effect.Success<ReturnType<typeof listValidatedWikiChanges>>, unknown> {
  const data = yield* decodeEffectWith(decodeListWikiChanges, input)
  return yield* listValidatedWikiChanges(ctx, data)
})
export type { WikiChangeEvent } from './wiki-changes.ts'
