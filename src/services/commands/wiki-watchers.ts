import { BrowserCrypto } from '@effect/platform-browser'
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm'
import { String, Array, Iterable, Predicate, Number, Effect } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { flattenError } from 'zod'

import {
  ListWikiChangesInputSchema,
  ListWikiNotificationsInputSchema,
  MarkWikiNotificationsReadInputSchema,
  WatchWikiPageInputSchema,
} from '#contracts/inputs/wiki.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { wikiPagePath, withWikiPageUrl } from '#contracts/urls.ts'
/*
 * PROJ-493 (R11): watch/unwatch per page or subtree, a per-user notification list, and
 * list_wiki_changes — cheap delta polling for agents.
 *
 * No dependency on services/wiki.ts (avoids a circular import — wiki.ts calls into this
 * file's notifyWikiWatchers on every write). Page resolution + visibility checks are
 * duplicated in miniature here rather than imported, mirroring services/wiki-links.ts's
 * resolveSlugTargets precedent.
 */
import { drizzle, schema } from '#db'

import { assertProjectAccess, usersWithProjectReadAccess } from './access.ts'
import { NotFoundError, ValidationError } from './errors.ts'
import { inChunks, selectInChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { listValidatedWikiChanges } from './wiki-changes.ts'
import { idFirst, idOrSlugMatch, WIKI_MAX_NESTING_DEPTH } from './wiki-lookup.ts'

type Orm = ReturnType<typeof drizzle<typeof schema>>

interface ResolvedWatchTarget {
  id: string
  slug: string
  title: string
  projectId: string | null
  parentId: string | null
}

const watchTargetColumns = {
  id: schema.wikiPages.id,
  slug: schema.wikiPages.slug,
  title: schema.wikiPages.title,
  projectId: schema.wikiPages.projectId,
  parentId: schema.wikiPages.parentId,
}

const findRedirectedWatchTarget = async function findRedirectedWatchTarget(
  orm: Orm,
  workspaceId: string,
  oldSlug: string,
): Promise<ResolvedWatchTarget | undefined> {
  const redirect = await orm
    .select({ pageId: schema.wikiRedirects.pageId })
    .from(schema.wikiRedirects)
    .where(and(eq(schema.wikiRedirects.workspaceId, workspaceId), eq(schema.wikiRedirects.oldSlug, oldSlug)))
    .get()
  if (!redirect) {
    return undefined
  }
  return orm
    .select(watchTargetColumns)
    .from(schema.wikiPages)
    .where(
      and(
        eq(schema.wikiPages.id, redirect.pageId),
        eq(schema.wikiPages.workspaceId, workspaceId),
        isNull(schema.wikiPages.deletedAt),
      ),
    )
    .get()
}

/*
 * PROJ-493: same id-or-slug + redirect-fallback resolution as services/wiki.ts's
 * resolvePageByIdOrSlug, plus the same project-visibility check as assertWikiPageVisible —
 * duplicated (not imported) to avoid a circular import, see module comment above.
 */
const resolveWatchTarget = async function resolveWatchTarget(
  ctx: ServiceCtx,
  idOrSlug: string,
): Promise<ResolvedWatchTarget> {
  const orm = drizzle(ctx.db, { schema })
  const direct = await orm
    .select(watchTargetColumns)
    .from(schema.wikiPages)
    .where(
      and(
        idOrSlugMatch(idOrSlug),
        eq(schema.wikiPages.workspaceId, ctx.workspaceId),
        /*
         * PROJ-496: a trashed page can't be (un)watched — same "trashed = gone" rule
         * as every other page reference entry point (services/wiki.ts).
         */
        isNull(schema.wikiPages.deletedAt),
      ),
    )
    .orderBy(idFirst(idOrSlug))
    .get()

  const page = direct ?? (await findRedirectedWatchTarget(orm, ctx.workspaceId, idOrSlug))
  if (!page) {
    throw new NotFoundError('Wiki page not found')
  }

  if (Predicate.isNotNullish(page.projectId)) {
    await assertProjectAccess(ctx, page.projectId, {
      mode: 'read',
      notFoundMessage: 'Wiki page not found',
      projectLoadedFromWorkspaceRow: true,
    })
  }
  return page
}

export const watchWikiPage = Effect.fn('watchWikiPage')(function* (ctx: ServiceCtx, idOrSlug: string, input: unknown) {
  const parsed = WatchWikiPageInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const subtree = parsed.data?.subtree === true
  const page = yield* Effect.promise(async () => resolveWatchTarget(ctx, idOrSlug))

  const orm = drizzle(ctx.db, { schema })
  const now = currentEpochSeconds()
  const cryptoService = yield* SecureRandom.SecureRandom.pipe(Effect.provide(BrowserCrypto.layerSecureRandom))
  const upsert = orm
    .insert(schema.wikiWatchers)
    .values(
      fieldsInOrder([
        ['id', yield* cryptoService.uuidV4()],
        ['workspaceId', ctx.workspaceId],
        ['userId', ctx.userId],
        ['pageId', page.id],
        ['subtree', subtree],
        ['createdAt', now],
      ]),
    )
    .onConflictDoUpdate({
      target: [schema.wikiWatchers.workspaceId, schema.wikiWatchers.userId, schema.wikiWatchers.pageId],
      set: { subtree },
    })

  yield* Effect.promise(async () => upsert.execute())
  return { ok: true, pageId: page.id, subtree, url: wikiPagePath(page.slug) }
})

export const unwatchWikiPage = async function unwatchWikiPage(
  ctx: ServiceCtx,
  idOrSlug: string,
): Promise<{ ok: boolean }> {
  const page = await resolveWatchTarget(ctx, idOrSlug)
  const orm = drizzle(ctx.db, { schema })
  await orm
    .delete(schema.wikiWatchers)
    .where(
      and(
        eq(schema.wikiWatchers.workspaceId, ctx.workspaceId),
        eq(schema.wikiWatchers.userId, ctx.userId),
        eq(schema.wikiWatchers.pageId, page.id),
      ),
    )
  return { ok: true }
}

type WikiWatchResult = Pick<typeof schema.wikiWatchers.$inferSelect, 'id' | 'pageId' | 'subtree' | 'createdAt'> &
  Pick<typeof schema.wikiPages.$inferSelect, 'slug' | 'title'> & { url: string }

export const listWikiWatches = async function listWikiWatches(ctx: ServiceCtx): Promise<WikiWatchResult[]> {
  const orm = drizzle(ctx.db, { schema })
  const rows = await orm
    .select({
      id: schema.wikiWatchers.id,
      pageId: schema.wikiWatchers.pageId,
      subtree: schema.wikiWatchers.subtree,
      createdAt: schema.wikiWatchers.createdAt,
      slug: schema.wikiPages.slug,
      title: schema.wikiPages.title,
    })
    .from(schema.wikiWatchers)
    .innerJoin(schema.wikiPages, eq(schema.wikiPages.id, schema.wikiWatchers.pageId))
    .where(
      and(
        eq(schema.wikiWatchers.workspaceId, ctx.workspaceId),
        eq(schema.wikiWatchers.userId, ctx.userId),
        /*
         * PROJ-496: a watch row on a page that's since been trashed lingers until
         * purge (deleteWikiWatchersForPages now only runs at purge time) — filtered
         * out here so the caller's watch list doesn't show a page they can't open.
         */
        isNull(schema.wikiPages.deletedAt),
      ),
    )
    .orderBy(desc(schema.wikiWatchers.createdAt))

  return rows.map((row) => withWikiPageUrl(row))
}

type WikiPageChange = Readonly<{
  pageId: string
  parentId: string | null | undefined
  slug: string
  title: string
  action: 'created' | 'updated' | 'deleted'
}>

/*
 * PROJ-493/PROJ-820: walks UP from `pageId` through parent_id, bounded by the wiki's
 * own max nesting depth (WIKI_MAX_NESTING_DEPTH — services/wiki.ts's
 * validateParentDepth) plus one for headroom. Takes `parentId` explicitly (rather than
 * re-reading pageId's own row) so callers can use it for a page that's about to be
 * created (parentId known, pageId's row doesn't exist yet) or one that's mid-delete
 * (parentId captured before the row is removed).
 */
const resolveAncestorChain = async function resolveAncestorChain(
  ctx: ServiceCtx,
  page: Pick<WikiPageChange, 'pageId' | 'parentId'>,
): Promise<string[]> {
  const chain = [page.pageId]
  // oxlint-disable-next-line rules/no-let -- The cursor advances up the current parent chain until the depth or root limit.
  let cur = page.parentId
  while (
    Predicate.isNotNullish(cur) &&
    String.isNonEmpty(cur) &&
    chain.length <= Number.increment(WIKI_MAX_NESTING_DEPTH)
  ) {
    chain.push(cur)
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each parent lookup supplies the next ancestor ID until the chain ends or reaches the depth limit.
    const row = await ctx.db
      .prepare('SELECT parent_id FROM wiki_pages WHERE id = ? AND workspace_id = ?')
      .bind(cur, ctx.workspaceId)
      .first<{ parent_id: string | null }>()
    if (!isNonEmptyText(row?.parent_id)) {
      break
    }
    cur = row.parent_id
  }
  return chain
}

const ACTION_LABEL: Record<'created' | 'updated' | 'deleted', string> = {
  created: 'Created',
  deleted: 'Deleted',
  updated: 'Updated',
}

/*
 * PROJ-821: a watch row outlives the watcher's access — a removed member, or one whose
 * group lost its grant on the page's project, must not keep receiving notifications
 * (which carry the page title). Access is checked per recipient at send time; watch
 * rows themselves are left alone, so restoring access restores notifications.
 */
const filterRecipientsWithAccess = async function filterRecipientsWithAccess<
  E extends { userId: string; pageId: string },
>(ctx: ServiceCtx, orm: Orm, entries: Readonly<E[]>): Promise<E[]> {
  const pageIds = [...new Set(entries.map((entry) => entry.pageId))]
  // Trashed pages are included on purpose: "deleted" notifications are sent for them.
  const pages = await selectInChunks(orm, pageIds, (chunk) =>
    orm
      .select({ id: schema.wikiPages.id, projectId: schema.wikiPages.projectId })
      .from(schema.wikiPages)
      .where(and(eq(schema.wikiPages.workspaceId, ctx.workspaceId), inArray(schema.wikiPages.id, chunk))),
  )
  const projectOf = new Map(pages.map(({ id, projectId }) => [id, projectId ?? undefined]))

  const usersByProject = new Map<string | undefined, Set<string>>()
  Iterable.forEach(entries, (entry) => {
    if (!projectOf.has(entry.pageId)) {
      // Page not in this workspace — never deliver
      return
    }
    const projectId = projectOf.get(entry.pageId)
    const users = usersByProject.get(projectId) ?? new Set<string>()
    users.add(entry.userId)
    usersByProject.set(projectId, users)
  })
  const allowedByProject = new Map(
    await globalThis.Array.fromAsync(
      usersByProject,
      async ([projectId, users]) => [projectId, await usersWithProjectReadAccess(ctx, projectId, [...users])] as const,
    ),
  )

  return entries.filter((entry) => {
    if (!projectOf.has(entry.pageId)) {
      return false
    }
    return allowedByProject.get(projectOf.get(entry.pageId))?.has(entry.userId) ?? false
  })
}

const insertNotifications = async function insertNotifications(
  ctx: ServiceCtx,
  orm: Orm,
  entries: Readonly<
    {
      userId: string
      pageId: string
      slug: string
      title: string
      action: 'created' | 'updated' | 'deleted'
    }[]
  >,
): Promise<void> {
  if (Array.isReadonlyArrayEmpty(entries)) {
    return
  }
  const deliverable = await filterRecipientsWithAccess(ctx, orm, entries)
  if (Array.isArrayEmpty(deliverable)) {
    return
  }
  const now = currentEpochSeconds()
  const values = deliverable.map((delivery) => ({
    // oxlint-disable-next-line rules/no-raw-crypto -- Allocate notification IDs synchronously in delivery order before batch inserts.
    id: crypto.randomUUID(),
    workspaceId: ctx.workspaceId,
    userId: delivery.userId,
    pageId: delivery.pageId,
    pageSlug: delivery.slug,
    pageTitle: delivery.title,
    action: delivery.action,
    actorId: ctx.userId,
    summary: `${ACTION_LABEL[delivery.action]}: ${delivery.title}`,
    createdAt: now,
  }))

  /*
   * Each row binds 10 parameters, so eight rows fit under D1's 100-parameter cap
   * (services/sql.ts#inChunks is calibrated for single-param-per-item IN-lists, not
   * multi-column inserts — same rationale as wiki-links.ts's LINK_INSERT_CHUNK_SIZE).
   */
  const NOTIFICATION_INSERT_CHUNK_SIZE = 8
  // oxlint-disable-next-line rules/no-for-loops -- Insert eight recipients per D1 statement and stop issuing batches if a write fails.
  for (const batch of Iterable.chunksOf(values, NOTIFICATION_INSERT_CHUNK_SIZE)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Wait for this notification batch to commit before starting the next one.
    await orm.insert(schema.wikiNotifications).values(batch)
  }
}

/*
 * PROJ-493: called from services/wiki.ts after every create/update/patch/delete write
 * (not called at all when the affected page is currently flagged `is_template` — R9
 * template pages are scaffolding, not content watchers signed up to be notified about;
 * see the PR description for this reasoned call). A watch on page P matches a change to
 * page X when either P === X (a direct watch, regardless of its subtree flag) or P is a
 * PROPER ancestor of X and the watch has subtree=true. The actor is never notified of
 * their own change.
 */
export const notifyWikiWatchers = async function notifyWikiWatchers(
  ctx: ServiceCtx,
  opts: WikiPageChange,
): Promise<void> {
  const ancestorIds = await resolveAncestorChain(ctx, opts)
  const orm = drizzle(ctx.db, { schema })
  const matchesWatch = or(eq(schema.wikiWatchers.pageId, opts.pageId), eq(schema.wikiWatchers.subtree, true))
  const rows = await orm
    .select({ userId: schema.wikiWatchers.userId })
    .from(schema.wikiWatchers)
    .where(
      and(
        eq(schema.wikiWatchers.workspaceId, ctx.workspaceId),
        inArray(schema.wikiWatchers.pageId, ancestorIds),
        matchesWatch,
      ),
    )

  const userIds = [...new Set(rows.map((row) => row.userId))].filter((id) => id !== ctx.userId)
  if (Array.isArrayEmpty(userIds)) {
    return
  }

  await insertNotifications(
    ctx,
    orm,
    userIds.map((userId) => ({
      userId,
      pageId: opts.pageId,
      slug: opts.slug,
      title: opts.title,
      action: opts.action,
    })),
  )
}

/*
 * PROJ-493: a cascade delete also removes every descendant page. Watchers rooted at (or
 * above) the cascade root already got the single root-level notification, but a watcher
 * whose watch row points AT one of the descendants matches only that descendant — without
 * this they'd be told nothing at all and then have their watch row removed underneath
 * them. One notification per (watcher, deleted descendant they watched).
 *
 * PROJ-496 follow-up: also used by undeleteWikiPage's cascade-restore path (action:
 * "updated") so a descendant watcher hears about the restore too, mirroring the delete
 * side — otherwise they'd get a "deleted" event with no matching "restored" one.
 */
export const notifyCascadeDescendantWatchers = async function notifyCascadeDescendantWatchers(
  ctx: ServiceCtx,
  descendants: Readonly<{ id: string; slug: string; title: string; isTemplate: boolean }[]>,
  action: 'created' | 'updated' | 'deleted' = 'deleted',
): Promise<void> {
  const pages = descendants.filter((page) => !page.isTemplate)
  if (Array.isArrayEmpty(pages)) {
    return
  }

  const orm = drizzle(ctx.db, { schema })
  const rows = await selectInChunks(
    orm,
    pages.map((page) => page.id),
    (chunk) =>
      orm
        .select({
          userId: schema.wikiWatchers.userId,
          pageId: schema.wikiWatchers.pageId,
        })
        .from(schema.wikiWatchers)
        .where(and(eq(schema.wikiWatchers.workspaceId, ctx.workspaceId), inArray(schema.wikiWatchers.pageId, chunk))),
  )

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

  await insertNotifications(ctx, orm, entries)
}

/*
 * PROJ-493: mirror wiki_watchers.page_id's ON DELETE CASCADE at the app level, same
 * PROJ-407 precedent as deleteWikiPageAttachments/deleteWikiLinksForPages — D1 does not
 * guarantee FK enforcement on every connection, so leaning on the FK alone would leave
 * watch rows pointing at pages that no longer exist.
 */
export const deleteWikiWatchersForPages = async function deleteWikiWatchersForPages(
  ctx: ServiceCtx,
  pageIds: string[],
): Promise<void> {
  if (Array.isArrayEmpty(pageIds)) {
    return
  }
  const orm = drizzle(ctx.db, { schema })
  await inChunks(pageIds, async (chunk) => {
    await orm
      .delete(schema.wikiWatchers)
      .where(and(eq(schema.wikiWatchers.workspaceId, ctx.workspaceId), inArray(schema.wikiWatchers.pageId, chunk)))
    return []
  })
}

type WikiNotificationResult = Pick<typeof schema.wikiNotifications.$inferSelect, 'id' | 'action' | 'createdAt'> & {
  slug: string
  title: string
  url: string
  pageId?: string
  actorId?: string
  summary?: string
  readAt?: number
}

export const listWikiNotifications = async function listWikiNotifications(
  ctx: ServiceCtx,
  input: unknown,
): Promise<WikiNotificationResult[]> {
  const parsed = ListWikiNotificationsInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { unreadOnly, limit, offset } = parsed.data

  const orm = drizzle(ctx.db, { schema })
  const conditions = [
    eq(schema.wikiNotifications.workspaceId, ctx.workspaceId),
    eq(schema.wikiNotifications.userId, ctx.userId),
  ]
  if (unreadOnly) {
    conditions.push(isNull(schema.wikiNotifications.readAt))
  }

  const rows = await orm
    .select({
      id: schema.wikiNotifications.id,
      pageId: schema.wikiNotifications.pageId,
      slug: schema.wikiNotifications.pageSlug,
      title: schema.wikiNotifications.pageTitle,
      action: schema.wikiNotifications.action,
      actorId: schema.wikiNotifications.actorId,
      summary: schema.wikiNotifications.summary,
      createdAt: schema.wikiNotifications.createdAt,
      readAt: schema.wikiNotifications.readAt,
    })
    .from(schema.wikiNotifications)
    .where(and(...conditions))
    .orderBy(desc(schema.wikiNotifications.createdAt))
    .limit(limit)
    .offset(offset)

  return rows.map((row) =>
    withWikiPageUrl({
      ...row,
      actorId: row.actorId ?? undefined,
      readAt: row.readAt ?? undefined,
    }),
  )
}

export const markWikiNotificationsRead = async function markWikiNotificationsRead(
  ctx: ServiceCtx,
  input: unknown,
): Promise<{ ok: boolean }> {
  const parsed = MarkWikiNotificationsReadInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const selection = parsed.data

  const orm = drizzle(ctx.db, { schema })
  const now = currentEpochSeconds()
  const conditions = [
    eq(schema.wikiNotifications.workspaceId, ctx.workspaceId),
    eq(schema.wikiNotifications.userId, ctx.userId),
  ]
  const markRead =
    selection.kind === 'ids'
      ? inChunks(selection.ids, async (chunk) => {
          await orm
            .update(schema.wikiNotifications)
            .set({ readAt: now })
            .where(and(...conditions, inArray(schema.wikiNotifications.id, chunk)))
          return []
        })
      : orm
          .update(schema.wikiNotifications)
          .set({ readAt: now })
          .where(and(...conditions))
  await markRead

  return { ok: true }
}

export const listWikiChanges = async function listWikiChanges(
  ctx: ServiceCtx,
  input: unknown,
): Promise<Awaited<ReturnType<typeof listValidatedWikiChanges>>> {
  const parsed = ListWikiChangesInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  return listValidatedWikiChanges(ctx, parsed.data)
}
export type { WikiChangeEvent } from './wiki-changes.ts'
