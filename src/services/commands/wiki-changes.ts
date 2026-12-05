import { and, eq, gt, inArray, sql } from 'drizzle-orm'
import { String, Array, Iterable, Predicate, Number } from 'effect'

import type { ListWikiChangesInputSchema } from '#contracts/inputs/wiki.ts'
import { drizzle, schema } from '#db'

import { hasProjectAccess } from './access.ts'
import { selectInChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { WIKI_MAX_NESTING_DEPTH } from './wiki-lookup.ts'

type Orm = ReturnType<typeof drizzle<typeof schema>>

export interface WikiChangeEvent {
  id: string
  action: string
  pageId: string
  slug: string | null
  title: string | null
  projectId: string | null
  actorId: string | null
  createdAt: number
  /*
   * PROJ-526: for a cascade delete's root event only — ids of every page removed by the
   * cascade, INCLUDING the root's own id (== `pageId`), capped at MAX_DELETED_PAGE_IDS.
   * null for every non-cascade event, so a poller building a local mirror can evict
   * these ids without needing a separate activity row per descendant. Note: post-R14
   * (PROJ-496), "deleted" here means "trashed" — the pages are recoverable via
   * undelete_wiki_page within the retention window, so a poller should treat eviction
   * as provisional, not permanent.
   */
  deletedPageIds: string[] | null
  /*
   * PROJ-526: true when the cascade exceeded MAX_DELETED_PAGE_IDS and deletedPageIds was
   * truncated — deletedCount on the same event still reports the true total, so a poller
   * can detect a truncated mirror-eviction list and fall back to a full resync.
   */
  deletedPageIdsTruncated: boolean
}

const parseJsonObject = function parseJsonObject(raw: string | null): Record<string, unknown> | undefined {
  if (Predicate.isNullish(raw) || String.isEmpty(raw)) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return Predicate.isObject(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/*
 * PROJ-493: for created/updated events, current page state (slug/title/projectId) is
 * read live off wiki_pages — always up to date even if the page changed again since.
 * For deleted events there's no current row, so the same fields captured at delete time
 * in the activity diff (services/wiki.ts#deleteWikiPage) are used instead — including
 * projectId, which is what lets a deleted project-scoped page's event still be hidden
 * from a caller who can't see that project (the workspace-scoping invariant applies to
 * deleted pages too, not just live ones).
 * PROJ-869: `diff` now arrives as the raw JSON text (see listWikiChanges' CASE
 * expression, which only selects it for 'deleted' rows) rather than pre-parsed, since a
 * raw sql fragment loses the wiki_pages.diff column's mode:"json" auto-decoding.
 */
const extractDeletedPageInfo = function extractDeletedPageInfo(rawDiff: string | null): {
  slug: string | undefined
  title: string | undefined
  projectId: string | undefined
  deletedPageIds: string[] | undefined
  deletedPageIdsTruncated: boolean
} {
  const diff = parseJsonObject(rawDiff)
  return {
    slug: Predicate.isString(diff?.slug) ? diff.slug : undefined,
    title: Predicate.isString(diff?.title) ? diff.title : undefined,
    projectId: Predicate.isString(diff?.projectId) ? diff.projectId : undefined,

    /*
     * PROJ-526: only present on a cascade root's diff (services/wiki.ts#deleteWikiPage);
     * includes the root's own id — see WikiChangeEvent's doc for the full contract.
     */
    deletedPageIds: globalThis.Array.isArray(diff?.deletedPageIds)
      ? diff.deletedPageIds.filter((id) => Predicate.isString(id))
      : undefined,
    deletedPageIdsTruncated: diff?.deletedPageIdsTruncated === true,
  }
}

interface WikiActivityRow {
  id: string
  action: string
  entityId: string
  actorId: string | null
  // PROJ-869: raw JSON text, NULL for every non-'deleted' row (see listWikiChanges).
  diff: string | null
  createdAt: number
  pageSlug: string | null
  pageTitle: string | null
  pageProjectId: string | null
  pageDeletedAt: number | null
}

/*
 * PROJ-496: a "created"/"updated" event for a page that's now trashed is stale — the page
 * itself is excluded from every other read path, so the delta feed drops it too rather
 * than pointing an agent at a page get_wiki_page will 404 on. The "deleted" event for that
 * same trash action is NOT dropped: it's the one event that's supposed to report the page
 * went away.
 */
const eventFieldsFor = function eventFieldsFor(
  action: string,
  row: WikiActivityRow,
): {
  slug: string | null | undefined
  title: string | null | undefined
  eventProjectId: string | null | undefined
  deleted: ReturnType<typeof extractDeletedPageInfo> | undefined
} {
  const deleted = action === 'deleted' ? extractDeletedPageInfo(row.diff) : undefined
  return {
    slug: deleted ? deleted.slug : row.pageSlug,
    title: deleted ? deleted.title : row.pageTitle,
    eventProjectId: deleted ? deleted.projectId : row.pageProjectId,
    deleted,
  }
}

const isEventVisible = async function isEventVisible(
  projectId: string | undefined,
  eventProjectId: string | null | undefined,
  canSeeProject: (id: string) => Promise<boolean>,
): Promise<boolean> {
  if (Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId)) {
    return eventProjectId === projectId
  }
  if (Predicate.isNullish(eventProjectId)) {
    return true
  }
  return canSeeProject(eventProjectId)
}

/*
 * Resolves one activity row to an event, or undefined if it should be dropped (stale
 * trash-shadowed row, wrong project, or not visible to the caller).
 */
const toWikiChangeEvent = async function toWikiChangeEvent(
  row: WikiActivityRow,
  projectId: string | undefined,
  canSeeProject: (id: string) => Promise<boolean>,
): Promise<WikiChangeEvent | undefined> {
  const { action } = row
  if (action !== 'deleted' && Predicate.isNotNullish(row.pageDeletedAt) && Predicate.isNotNullish(row.pageDeletedAt)) {
    return undefined
  }

  const { slug, title, eventProjectId, deleted } = eventFieldsFor(action, row)
  if (!(await isEventVisible(projectId, eventProjectId, canSeeProject))) {
    return undefined
  }

  return {
    id: row.id,
    action,
    pageId: row.entityId,
    // oxlint-disable-next-line unicorn/no-null -- The change feed includes nullable event fields for incomplete historical activity.
    slug: slug ?? null,
    // oxlint-disable-next-line unicorn/no-null -- The change feed includes nullable event fields for incomplete historical activity.
    title: title ?? null,
    // oxlint-disable-next-line unicorn/no-null -- The change feed includes nullable event fields for incomplete historical activity.
    projectId: eventProjectId ?? null,
    actorId: row.actorId,
    createdAt: row.createdAt,
    // oxlint-disable-next-line unicorn/no-null -- The change feed includes nullable event fields for incomplete historical activity.
    deletedPageIds: deleted?.deletedPageIds ?? null,
    deletedPageIdsTruncated: deleted?.deletedPageIdsTruncated ?? false,
  }
}

/*
 * PROJ-493: resolves the (pageId -> is-watched) set for the caller, for list_wiki_changes'
 * watchedOnly filter. Mirrors notifyWikiWatchers' match rule (direct watch, or a
 * subtree watch on a proper ancestor) but walks the CURRENT tree — a page reparented out
 * of a watched subtree since the change occurred is (deliberately) not flagged watched,
 * same class of "current tree, not historical" approximation as the rest of this file.
 */
const loadWikiWatchSets = async function loadWikiWatchSets(
  ctx: ServiceCtx,
  orm: Orm,
): Promise<{ directWatchIds: Set<string>; subtreeRootIds: Set<string> }> {
  const watches = await orm
    .select({ pageId: schema.wikiWatchers.pageId, subtree: schema.wikiWatchers.subtree })
    .from(schema.wikiWatchers)
    .where(and(eq(schema.wikiWatchers.workspaceId, ctx.workspaceId), eq(schema.wikiWatchers.userId, ctx.userId)))
  return {
    directWatchIds: new Set(watches.map((watch) => watch.pageId)),
    subtreeRootIds: new Set(watches.filter((watch) => watch.subtree).map((watch) => watch.pageId)),
  }
}

/*
 * Walks every candidate's parent chain in lock-step — one batched query per tree level
 * (nesting is capped at WIKI_MAX_NESTING_DEPTH) rather than a per-candidate chain walk,
 * which would be O(candidates x depth) round-trips for a `limit` of up to 500. Mutates
 * `matched` in place.
 */
const matchSubtreeWatches = async function matchSubtreeWatches(
  orm: Orm,
  workspaceId: string,
  {
    pending,
    matched,
    subtreeRootIds,
  }: { pending: Map<string, string>; matched: Set<string>; subtreeRootIds: ReadonlySet<string> },
): Promise<void> {
  // oxlint-disable-next-line rules/no-for-loops -- Stop when all watches are resolved or the ancestor depth limit is reached.
  for (
    // oxlint-disable-next-line rules/no-let -- The depth advances one batched ancestor level at a time.
    let depth = 0;
    depth < Number.increment(WIKI_MAX_NESTING_DEPTH) && Boolean(pending.size);
    depth = Number.increment(depth)
  ) {
    const frontier = [...new Set(pending.values())]
    // oxlint-disable-next-line eslint/no-await-in-loop -- The returned parents determine which unmatched candidates advance to the next depth.
    const rows = await selectInChunks(orm, frontier, (chunk) =>
      orm
        .select({ id: schema.wikiPages.id, parentId: schema.wikiPages.parentId })
        .from(schema.wikiPages)
        .where(and(inArray(schema.wikiPages.id, chunk), eq(schema.wikiPages.workspaceId, workspaceId))),
    )
    const parentOf = new Map(rows.map((row) => [row.id, row.parentId]))
    Iterable.forEach(pending, ([candidate, cur]) => {
      const parent = parentOf.get(cur)
      if (Predicate.isNullish(parent)) {
        pending.delete(candidate)
      } else if (subtreeRootIds.has(parent)) {
        matched.add(candidate)
        pending.delete(candidate)
      } else {
        pending.set(candidate, parent)
      }
    })
  }
}

const watchedPageIds = async function watchedPageIds(
  ctx: ServiceCtx,
  orm: Orm,
  candidatePageIds: string[],
): Promise<Set<string>> {
  const { directWatchIds, subtreeRootIds } = await loadWikiWatchSets(ctx, orm)
  const hasDirectWatches = Boolean(directWatchIds.size)
  const hasSubtreeWatches = Boolean(subtreeRootIds.size)
  if (!hasDirectWatches && !hasSubtreeWatches) {
    return new Set()
  }

  const matched = new Set<string>()
  // Candidate page -> the ancestor its chain walk has currently reached.
  const pending = new Map<string, string>()
  Iterable.forEach(new Set(candidatePageIds), (pageId) => {
    if (directWatchIds.has(pageId)) {
      matched.add(pageId)
      return
    }
    if (hasSubtreeWatches) {
      pending.set(pageId, pageId)
    }
  })

  await matchSubtreeWatches(orm, ctx.workspaceId, { pending, matched, subtreeRootIds })
  return matched
}

/*
 * `since` is second-granular and exclusive, so a batch cut off mid-second by `limit` would
 * strand the rest of that second: the caller polls with nextSince = that second and `gt`
 * skips them forever. Drop the trailing partial second instead, so the next poll picks it
 * up whole. (If the WHOLE batch is one second there's nothing to trim — that needs `limit`
 * changes inside a single second, and the alternative is a poll that can never advance.)
 */
const trimTrailingPartialSecond = function trimTrailingPartialSecond<T extends { createdAt: number }>(
  rows: Readonly<T[]>,
  limit: number,
): Readonly<T[]> {
  if (rows.length !== limit || !Array.isReadonlyArrayNonEmpty(rows)) {
    return rows
  }
  const maxTs = Array.lastNonEmpty(rows).createdAt
  if (rows[0].createdAt === maxTs) {
    return rows
  }
  return rows.filter((row) => row.createdAt < maxTs)
}

/*
 * PROJ-493 (R11): cheap delta feed — piggybacks entirely on the `activity` table every
 * wiki_page write already populates (services/activity.ts#recordActivity, called from
 * every create/update/patch/delete path in services/wiki.ts) rather than a separate
 * change log. Defaults to every wiki page the caller can see (same visibility rule as
 * list_wiki_pages/search_wiki), NOT scoped to watched pages by default — a delta-polling
 * agent syncing "what changed in the wiki" is a broader use case than "what am I
 * watching", and requiring a watch registration for every page an agent wants to poll
 * would defeat the point of a cheap, low-ceremony polling tool. Pass watchedOnly=true to
 * narrow to watched pages. Unlike notifyWikiWatchers, this does NOT exclude template
 * pages — it's a ground-truth delta feed, not a notification stream, and callers that
 * care can filter client-side on the page's `type`/`is_template` themselves.
 */
export const listValidatedWikiChanges = async function listValidatedWikiChanges(
  ctx: ServiceCtx,
  input: ReturnType<typeof ListWikiChangesInputSchema.parse>,
): Promise<{
  changes: WikiChangeEvent[]
  nextSince: number
}> {
  const { since, limit, projectId, watchedOnly } = input

  if (Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId) && !(await hasProjectAccess(ctx, projectId))) {
    return { changes: [], nextSince: since }
  }

  const orm = drizzle(ctx.db, { schema })
  const rows = await orm
    .select({
      id: schema.activity.id,
      action: schema.activity.action,
      entityId: schema.activity.entityId,
      actorId: schema.activity.actorId,
      /*
       * PROJ-869: only 'deleted' events read `diff` at all (extractDeletedPageInfo,
       * for the small slug/title/projectId/deletedPageIds fields it captures) — every
       * other action returns NULL here instead of D1 shipping the full diff blob back
       * for every row, which is what made list_wiki_changes' response size scale with
       * page content size.
       */
      diff: sql<
        string | null
      >`CASE WHEN ${schema.activity.action} = 'deleted' THEN ${schema.activity.diff} ELSE NULL END`,
      createdAt: schema.activity.createdAt,
      pageSlug: schema.wikiPages.slug,
      pageTitle: schema.wikiPages.title,
      pageProjectId: schema.wikiPages.projectId,
      pageDeletedAt: schema.wikiPages.deletedAt,
    })
    .from(schema.activity)
    .leftJoin(schema.wikiPages, eq(schema.wikiPages.id, schema.activity.entityId))
    .where(
      and(
        eq(schema.activity.workspaceId, ctx.workspaceId),
        eq(schema.activity.entityType, 'wiki_page'),
        gt(schema.activity.createdAt, since),
      ),
    )
    .orderBy(schema.activity.createdAt)
    .limit(limit)

  const batch = trimTrailingPartialSecond(rows, limit)

  // One role lookup per distinct project in the batch, not per event.
  const roleCache = new Map<string, boolean>()
  const canSeeProject = async (id: string): Promise<boolean> => {
    const cached = roleCache.get(id)
    if (Predicate.isNotNullish(cached)) {
      return cached
    }
    const visible = await hasProjectAccess(ctx, id)
    roleCache.set(id, visible)
    return visible
  }

  const nextSince = Array.isReadonlyArrayNonEmpty(batch) ? Array.lastNonEmpty(batch).createdAt : since
  const changes = await globalThis.Array.fromAsync(batch, async (row) =>
    toWikiChangeEvent(row, projectId, canSeeProject),
  )
  const events = changes.filter((event) => Predicate.isNotNullish(event))

  if (watchedOnly) {
    const watched = await watchedPageIds(
      ctx,
      orm,
      events.map((selectedEvent) => selectedEvent.pageId),
    )
    return {
      changes: events.filter((selectedEvent) => watched.has(selectedEvent.pageId)),
      nextSince,
    }
  }

  return { changes: events, nextSince }
}
