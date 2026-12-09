import { Array, Effect, Iterable, Number, Predicate, String } from 'effect'

import type { ListWikiChangesInputSchema } from '#contracts/inputs/wiki.ts'
import { SQLITE_TRUE } from '#db'

import { hasProjectAccess } from './access.ts'
import listUserWikiWatchesQuery from './sql/list-user-wiki-watches.sql'
import listWikiChangesQuery from './sql/list-wiki-changes.sql'
import listWikiPageParentsByIdsQuery from './sql/list-wiki-page-parents-by-ids.sql'
import type { ServiceCtx } from './types.ts'
import { WIKI_MAX_NESTING_DEPTH } from './wiki-lookup.ts'

export interface WikiChangeEvent {
  id: string
  action: string
  pageId: string
  slug?: string
  title?: string
  projectId?: string
  actorId?: string
  createdAt: number
  deletedPageIds?: string[]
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
  diff: string | null
  createdAt: number
  pageSlug: string | null
  pageTitle: string | null
  pageProjectId: string | null
  pageDeletedAt: number | null
}

const eventFieldsFor = function eventFieldsFor(
  action: string,
  row: WikiActivityRow,
): {
  slug: string | undefined
  title: string | undefined
  eventProjectId: string | undefined
  deleted: ReturnType<typeof extractDeletedPageInfo> | undefined
} {
  const deleted = action === 'deleted' ? extractDeletedPageInfo(row.diff) : undefined
  return {
    slug: deleted ? deleted.slug : (row.pageSlug ?? undefined),
    title: deleted ? deleted.title : (row.pageTitle ?? undefined),
    eventProjectId: deleted ? deleted.projectId : (row.pageProjectId ?? undefined),
    deleted,
  }
}

const isEventVisible = Effect.fn('isEventVisible')(function* (
  projectId: string | undefined,
  eventProjectId: string | undefined,
  canSeeProject: (id: string) => Effect.Effect<boolean>,
): Effect.fn.Return<boolean> {
  if (Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId)) {
    return eventProjectId === projectId
  }
  if (Predicate.isNullish(eventProjectId)) {
    return true
  }
  return yield* canSeeProject(eventProjectId)
})

const toWikiChangeEvent = Effect.fn('toWikiChangeEvent')(function* (
  row: WikiActivityRow,
  projectId: string | undefined,
  canSeeProject: (id: string) => Effect.Effect<boolean>,
): Effect.fn.Return<WikiChangeEvent | undefined> {
  const { action } = row
  if (action !== 'deleted' && Predicate.isNotNullish(row.pageDeletedAt)) {
    return undefined
  }

  const { slug, title, eventProjectId, deleted } = eventFieldsFor(action, row)
  if (!(yield* isEventVisible(projectId, eventProjectId, canSeeProject))) {
    return undefined
  }

  return {
    id: row.id,
    action,
    pageId: row.entityId,
    slug,
    title,
    projectId: eventProjectId,
    actorId: row.actorId ?? undefined,
    createdAt: row.createdAt,
    deletedPageIds: deleted?.deletedPageIds,
    deletedPageIdsTruncated: deleted?.deletedPageIdsTruncated ?? false,
  }
})

const loadWikiWatchSets = async function loadWikiWatchSets(
  ctx: ServiceCtx,
): Promise<{ directWatchIds: Set<string>; subtreeRootIds: Set<string> }> {
  const watches = await listUserWikiWatchesQuery.run(ctx.db, {
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
  })
  return {
    directWatchIds: new Set(watches.map((watch) => watch.pageId)),
    subtreeRootIds: new Set(watches.filter((watch) => watch.subtree === SQLITE_TRUE).map((watch) => watch.pageId)),
  }
}

const matchSubtreeWatches = async function matchSubtreeWatches(
  db: D1Database,
  workspaceId: string,
  {
    pending,
    matched,
    subtreeRootIds,
  }: { pending: Map<string, string>; matched: Set<string>; subtreeRootIds: ReadonlySet<string> },
): Promise<void> {
  const visitLevel = async (depth: number): Promise<void> => {
    if (depth > WIKI_MAX_NESTING_DEPTH || !pending.size) {
      return
    }
    const frontier = [...new Set(pending.values())]
    const rows = await listWikiPageParentsByIdsQuery.run(db, {
      pageIdsJson: JSON.stringify(frontier),
      workspaceId,
    })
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
    await visitLevel(Number.increment(depth))
  }
  const candidateDepth = 0
  await visitLevel(candidateDepth)
}

const watchedPageIds = async function watchedPageIds(
  ctx: ServiceCtx,
  candidatePageIds: string[],
): Promise<Set<string>> {
  const { directWatchIds, subtreeRootIds } = await loadWikiWatchSets(ctx)
  const hasDirectWatches = Boolean(directWatchIds.size)
  const hasSubtreeWatches = Boolean(subtreeRootIds.size)
  if (!hasDirectWatches && !hasSubtreeWatches) {
    return new Set()
  }

  const matched = new Set<string>()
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

  await matchSubtreeWatches(ctx.db, ctx.workspaceId, { pending, matched, subtreeRootIds })
  return matched
}

const trimTrailingPartialSecond = function trimTrailingPartialSecond<T extends { createdAt: number }>(
  rows: T[],
  limit: number,
): T[] {
  if (rows.length !== limit || !Array.isReadonlyArrayNonEmpty(rows)) {
    return rows
  }
  const maxTs = Array.lastNonEmpty(rows).createdAt
  if (rows[0].createdAt === maxTs) {
    return rows
  }
  return rows.filter((row) => row.createdAt < maxTs)
}

export const listValidatedWikiChanges = Effect.fn('listValidatedWikiChanges')(function* (
  ctx: ServiceCtx,
  input: typeof ListWikiChangesInputSchema.Type,
): Effect.fn.Return<{
  changes: WikiChangeEvent[]
  nextSince: number
}> {
  const { since, limit, projectId, watchedOnly } = input

  if (Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId) && !(yield* hasProjectAccess(ctx, projectId))) {
    return { changes: [], nextSince: since }
  }

  const rows = yield* Effect.promise(async () =>
    listWikiChangesQuery.run(ctx.db, {
      limit,
      since,
      workspaceId: ctx.workspaceId,
    }),
  )

  const batch = trimTrailingPartialSecond(rows, limit)

  const roleCache = new Map<string, boolean>()
  const canSeeProject = Effect.fn('canSeeProject')(function* (id: string): Effect.fn.Return<boolean> {
    const cached = roleCache.get(id)
    if (Predicate.isNotNullish(cached)) {
      return cached
    }
    const visible = yield* hasProjectAccess(ctx, id)
    roleCache.set(id, visible)
    return visible
  })

  const nextSince = Array.isReadonlyArrayNonEmpty(batch) ? Array.lastNonEmpty(batch).createdAt : since
  const changes = yield* Effect.forEach(batch, (row) => toWikiChangeEvent(row, projectId, canSeeProject))
  const events = changes.filter((event) => Predicate.isNotNullish(event))

  if (watchedOnly) {
    const watched = yield* Effect.promise(async () =>
      watchedPageIds(
        ctx,
        events.map((selectedEvent) => selectedEvent.pageId),
      ),
    )
    return {
      changes: events.filter((selectedEvent) => watched.has(selectedEvent.pageId)),
      nextSince,
    }
  }

  return { changes: events, nextSince }
})
