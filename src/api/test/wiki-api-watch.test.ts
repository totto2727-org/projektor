import { expect, describe, test } from '@effect/vitest'
import { Schema } from 'effect'

import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import { currentEpochSeconds } from '#contracts/time.ts'

import { env } from './fixture-api.ts'
import { authHeaders } from './helpers.ts'
import type { JsonRpcError, JsonRpcResult } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { readNativeJson } from './response-json.ts'
import {
  advanceChangeCursor,
  limitD1ChangeProjection,
  retainDeletedPageIdentity,
  reportCascadeIds,
  filterInaccessibleChanges,
  narrowToWatchedChanges,
} from './wiki-api-change-feed-cases.ts'
import type { WikiCase } from './wiki-api-fixture.ts'
import { resetRateLimitAndFetch, mcpCall, isMcpError, mcpData } from './wiki-api-fixture.ts'
import { seedWikiWatcherScenario, WikiChangeItem } from './wiki-api-watch-fixture.ts'

const OptionalSlug = Schema.optional(Schema.String)

const WikiPageLinks = Schema.Array(Schema.Struct({ pageId: Schema.String })).pipe(Schema.mutable)

const watchChangesCases: WikiCase[] = [
  [
    'covers REST: watch/unwatch a page, watching again upserts the subtree flag instead of duplicating',
    async (): Promise<void> => {
      const { createPage, slug, token } = await seedWikiWatcherScenario()
      const page = await createPage('watch-me', 'Watch Me', 'content')

      const watchRes = await resetRateLimitAndFetch(`http://localhost/api/wiki/${page.slug}/watch`, {
        method: 'POST',
        headers: authHeaders(token, slug),
      })

      expect(watchRes.status).toBe(200)

      const watchesResponse = await resetRateLimitAndFetch('http://localhost/api/wiki/watches', {
        headers: authHeaders(token, slug),
      })
      const watches = await readNativeJson(watchesResponse, ApiResults.apiListWikiWatches)
      const initial = watches.filter((watch) => watch.pageId === page.id)

      expect(initial.map((watch) => watch.subtree)).toStrictEqual([false])

      // Watching the same page again with a different subtree flag upserts, not duplicates.
      await resetRateLimitAndFetch(
        `http://localhost/api/wiki/${page.slug}/watch`,
        requestOptionsWithBody('POST', authHeaders(token, slug), JSON.stringify({ subtree: true })),
      )
      const malformed = await resetRateLimitAndFetch(
        `http://localhost/api/wiki/${page.slug}/watch`,
        requestOptionsWithBody('POST', authHeaders(token, slug), '{'),
      )
      const updatedWatchesResponse = await resetRateLimitAndFetch('http://localhost/api/wiki/watches', {
        headers: authHeaders(token, slug),
      })
      const updatedWatches = await readNativeJson(updatedWatchesResponse, ApiResults.apiListWikiWatches)
      const flags = updatedWatches.filter((watch) => watch.pageId === page.id).map((watch) => watch.subtree)

      expect({ malformedStatus: malformed.status, flags }).toStrictEqual({
        malformedStatus: HTTP_BAD_REQUEST,
        flags: [true],
      })

      const unwatchRes = await resetRateLimitAndFetch(`http://localhost/api/wiki/${page.slug}/watch`, {
        headers: authHeaders(token, slug),
        method: 'DELETE',
      })

      expect(unwatchRes.status).toBe(200)

      const removedWatchesResponse = await resetRateLimitAndFetch('http://localhost/api/wiki/watches', {
        headers: authHeaders(token, slug),
      })
      const remainingWatches = await readNativeJson(removedWatchesResponse, ApiResults.apiListWikiWatches)

      expect(remainingWatches.some((watch) => watch.pageId === page.id)).toBe(false)
    },
  ],
  [
    'a direct watcher is notified when someone else edits the page, never for their own edit',
    async (): Promise<void> => {
      const { createPage, notifications, seedWatcher, slug, token, userId } = await seedWikiWatcherScenario()
      const page = await createPage('direct-watch', 'Direct Watch', 'content')
      const watcher = await seedWatcher()
      await resetRateLimitAndFetch(`http://localhost/api/wiki/${page.slug}/watch`, {
        method: 'POST',
        headers: authHeaders(watcher.token, slug),
      })

      await resetRateLimitAndFetch(
        `http://localhost/api/wiki/${page.slug}`,
        requestOptionsWithBody('PUT', authHeaders(watcher.token, slug), JSON.stringify({ content: 'self edit' })),
      )

      await expect(notifications(watcher.token)).resolves.toStrictEqual([])

      await resetRateLimitAndFetch(
        `http://localhost/api/wiki/${page.slug}`,
        requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'other edit' })),
      )
      const notifs = await notifications(watcher.token)

      expect(notifs).toHaveLength(1)
      expect(notifs[0]).toMatchObject({ action: 'updated', pageId: page.id, actorId: userId })
    },
  ],
  [
    'unwatching stops further notifications',
    async (): Promise<void> => {
      const { createPage, notifications, seedWatcher, slug, token } = await seedWikiWatcherScenario()
      const page = await createPage('unwatch-stop', 'Unwatch Stop', 'content')
      const watcher = await seedWatcher()
      await resetRateLimitAndFetch(`http://localhost/api/wiki/${page.slug}/watch`, {
        method: 'POST',
        headers: authHeaders(watcher.token, slug),
      })
      await resetRateLimitAndFetch(`http://localhost/api/wiki/${page.slug}/watch`, {
        headers: authHeaders(watcher.token, slug),
        method: 'DELETE',
      })
      await resetRateLimitAndFetch(
        `http://localhost/api/wiki/${page.slug}`,
        requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'after unwatch' })),
      )

      await expect(notifications(watcher.token)).resolves.toStrictEqual([])
    },
  ],
  [
    'subtree watch covers a page created now under it AND a later edit to that descendant',
    async (): Promise<void> => {
      const { createPage, notifications, seedWatcher, slug, token } = await seedWikiWatcherScenario()
      const parent = await createPage('parent-page', 'Parent Page', 'content')
      const watcher = await seedWatcher()
      await resetRateLimitAndFetch(
        `http://localhost/api/wiki/${parent.slug}/watch`,
        requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({ subtree: true })),
      )

      const child = await createPage('child-page', 'Child Page', { content: 'child', parentId: parent.id })
      const creationNotices = await notifications(watcher.token)

      expect(creationNotices).toContainEqual(expect.objectContaining({ action: 'created', pageId: child.id }))

      await resetRateLimitAndFetch(
        `http://localhost/api/wiki/${child.slug}`,
        requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'child v2' })),
      )
      const updateNotices = await notifications(watcher.token)

      expect(updateNotices.filter((notification) => notification.pageId === child.id)).toHaveLength(2)
    },
  ],
  [
    "a direct-only (non-subtree) watch on the parent does NOT notify for a descendant's changes",
    async (): Promise<void> => {
      const { createPage, notifications, seedWatcher, slug } = await seedWikiWatcherScenario()
      const parent = await createPage('parent-narrow', 'Parent Narrow', 'content')
      const watcher = await seedWatcher()
      await resetRateLimitAndFetch(
        `http://localhost/api/wiki/${parent.slug}/watch`,
        requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({ subtree: false })),
      )
      await createPage('child-narrow', 'Child Narrow', { content: 'child', parentId: parent.id })

      await expect(notifications(watcher.token)).resolves.toStrictEqual([])
    },
  ],
  [
    'template pages never generate watcher notifications',
    async (): Promise<void> => {
      const { createPage, notifications, seedWatcher, slug, token } = await seedWikiWatcherScenario()
      const page = await createPage('watch-template', 'Watch Template', '---\ntemplate: true\n---\nbody')
      const watcher = await seedWatcher()
      await resetRateLimitAndFetch(`http://localhost/api/wiki/${page.slug}/watch`, {
        method: 'POST',
        headers: authHeaders(watcher.token, slug),
      })
      await resetRateLimitAndFetch(
        `http://localhost/api/wiki/${page.slug}`,
        requestOptionsWithBody(
          'PUT',
          authHeaders(token, slug),
          JSON.stringify({ content: '---\ntemplate: true\n---\nedited' }),
        ),
      )

      await expect(notifications(watcher.token)).resolves.toStrictEqual([])
    },
  ],
  [
    "a cascade delete generates a single 'deleted' notification for the root, not one per descendant",
    async (): Promise<void> => {
      const { createPage, notifications, seedWatcher, slug, token } = await seedWikiWatcherScenario()
      const parent = await createPage('cascade-parent', 'Cascade Parent', 'content')
      await createPage('cascade-child', 'Cascade Child', { content: 'child', parentId: parent.id })
      const watcher = await seedWatcher()
      await resetRateLimitAndFetch(
        `http://localhost/api/wiki/${parent.slug}/watch`,
        requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({ subtree: true })),
      )

      const delRes = await resetRateLimitAndFetch(`http://localhost/api/wiki/${parent.slug}?cascade=true`, {
        headers: authHeaders(token, slug),
        method: 'DELETE',
      })

      expect(delRes.status).toBe(200)

      const notifs = await notifications(watcher.token)
      const deleteNotifs = notifs.filter((notification) => notification.action === 'deleted')

      expect(deleteNotifs).toHaveLength(1)
      expect(deleteNotifs[0]).toMatchObject({ pageId: parent.id, slug: 'cascade-parent' })
    },
  ],
  [
    'a cascade delete notifies someone watching a DESCENDANT directly, and clears their watch row',
    async (): Promise<void> => {
      const { createPage, notifications, seedWatcher, slug, token } = await seedWikiWatcherScenario()
      const parent = await createPage('cascade-root', 'Cascade Root', 'content')
      const child = await createPage('cascade-kid', 'Cascade Kid', { content: 'child', parentId: parent.id })
      const watcher = await seedWatcher()
      await resetRateLimitAndFetch(`http://localhost/api/wiki/${child.slug}/watch`, {
        method: 'POST',
        headers: authHeaders(watcher.token, slug),
      })

      const delRes = await resetRateLimitAndFetch(`http://localhost/api/wiki/${parent.slug}?cascade=true`, {
        headers: authHeaders(token, slug),
        method: 'DELETE',
      })

      expect(delRes.status).toBe(200)

      const workspaceNotifications = await notifications(watcher.token)
      const deleteNotifs = workspaceNotifications.filter((notification) => notification.action === 'deleted')

      expect(deleteNotifs).toHaveLength(1)
      expect(deleteNotifs[0]).toMatchObject({ pageId: child.id, slug: 'cascade-kid' })

      /*
       * PROJ-496: the watch row itself is no longer cleared at delete time (that moved
       * to purge, along with R2/wiki_links/wiki_drafts cleanup) — but the trashed page
       * still drops out of the caller's watch LIST (listWikiWatches filters deleted_at).
       */
      const watchesRes = await resetRateLimitAndFetch('http://localhost/api/wiki/watches', {
        headers: authHeaders(watcher.token, slug),
      })

      await expect(watchesRes.json()).resolves.toStrictEqual([])

      const stillThere = await env.DB.prepare('SELECT COUNT(*) AS c FROM wiki_watchers WHERE page_id = ?')
        .bind(child.id)
        .first<{ c: number }>()

      expect(stillThere?.c).toBe(1)
    },
  ],
  [
    'a cascade undelete notifies someone watching a DESCENDANT (PROJ-496: symmetric with cascade delete)',
    async (): Promise<void> => {
      const { createPage, notifications, seedWatcher, slug, token } = await seedWikiWatcherScenario()
      const parent = await createPage('cascade-restore-root', 'Cascade Restore Root', 'content')
      const child = await createPage('cascade-restore-kid', 'Cascade Restore Kid', {
        content: 'child',
        parentId: parent.id,
      })
      const watcher = await seedWatcher()
      await resetRateLimitAndFetch(`http://localhost/api/wiki/${child.slug}/watch`, {
        method: 'POST',
        headers: authHeaders(watcher.token, slug),
      })

      const delRes = await resetRateLimitAndFetch(`http://localhost/api/wiki/${parent.slug}?cascade=true`, {
        headers: authHeaders(token, slug),
        method: 'DELETE',
      })

      expect(delRes.status).toBe(200)

      const undeleteRes = await resetRateLimitAndFetch(`http://localhost/api/wiki/trash/${parent.id}/undelete`, {
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(undeleteRes.status).toBe(200)

      const workspaceNotifications = await notifications(watcher.token)
      const restoreNotifs = workspaceNotifications.filter((notification) => notification.action === 'updated')

      expect(restoreNotifs).toHaveLength(1)
      expect(restoreNotifs[0]).toMatchObject({ pageId: child.id, slug: 'cascade-restore-kid' })
    },
  ],
  [
    'unreadOnly=false / watchedOnly=false are honored as false, not coerced true',
    async (): Promise<void> => {
      const { createPage, notifications, seedWatcher, slug, token } = await seedWikiWatcherScenario()
      const page = await createPage('bool-param', 'Bool Param', 'content')
      const watcher = await seedWatcher()
      await resetRateLimitAndFetch(`http://localhost/api/wiki/${page.slug}/watch`, {
        method: 'POST',
        headers: authHeaders(watcher.token, slug),
      })
      const t0 = currentEpochSeconds() - 1
      await resetRateLimitAndFetch(
        `http://localhost/api/wiki/${page.slug}`,
        requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v2' })),
      )
      await resetRateLimitAndFetch(
        'http://localhost/api/wiki/notifications/read',
        requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({ all: true })),
      )

      await expect(notifications(watcher.token, '?unreadOnly=true')).resolves.toHaveLength(0)
      await expect(notifications(watcher.token, '?unreadOnly=false')).resolves.toHaveLength(1)

      // The watcher watches nothing but `page`; watchedOnly=false must not narrow.
      await createPage('bool-unwatched', 'Bool Unwatched', 'other')
      const res = await resetRateLimitAndFetch(`http://localhost/api/wiki/changes?since=${t0}&watchedOnly=false`, {
        headers: authHeaders(watcher.token, slug),
      })
      const bodyShape = Schema.Struct({
        changes: Schema.Array(Schema.Struct({ slug: OptionalSlug })).pipe(Schema.mutable),
      })
      const body = await readNativeJson(res, bodyShape)

      expect(body.changes.map((change) => change.slug)).toContain('bool-unwatched')
    },
  ],
  [
    'mark_wiki_notifications_read: by explicit ids, then all:true',
    async (): Promise<void> => {
      const { createPage, notifications, seedWatcher, slug, token } = await seedWikiWatcherScenario()
      const page = await createPage('read-flag', 'Read Flag', 'content')
      const watcher = await seedWatcher()
      await resetRateLimitAndFetch(`http://localhost/api/wiki/${page.slug}/watch`, {
        method: 'POST',
        headers: authHeaders(watcher.token, slug),
      })
      await resetRateLimitAndFetch(
        `http://localhost/api/wiki/${page.slug}`,
        requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v2' })),
      )
      await resetRateLimitAndFetch(
        `http://localhost/api/wiki/${page.slug}`,
        requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v3' })),
      )

      const unread = await notifications(watcher.token, '?unreadOnly=true')

      expect(unread).toHaveLength(2)

      const readUrl = 'http://localhost/api/wiki/notifications/read'
      const headers = authHeaders(watcher.token, slug)
      const omitted = await resetRateLimitAndFetch(readUrl, { method: 'POST', headers })
      const malformed = await resetRateLimitAndFetch(readUrl, requestOptionsWithBody('POST', headers, '{"all":true'))

      expect([omitted.status, malformed.status]).toStrictEqual([HTTP_BAD_REQUEST, HTTP_BAD_REQUEST])
      await expect(notifications(watcher.token, '?unreadOnly=true')).resolves.toHaveLength(2)

      await resetRateLimitAndFetch(
        'http://localhost/api/wiki/notifications/read',
        requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({ ids: [unread[0].id] })),
      )

      await expect(notifications(watcher.token, '?unreadOnly=true')).resolves.toHaveLength(1)

      await resetRateLimitAndFetch(
        'http://localhost/api/wiki/notifications/read',
        requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({ all: true })),
      )

      await expect(notifications(watcher.token, '?unreadOnly=true')).resolves.toHaveLength(0)
    },
  ],
  ["list_wiki_changes: since is exclusive, nextSince advances, default scope isn't watched-only", advanceChangeCursor],
  /*
   * PROJ-869: list_wiki_changes used to select the full activity `diff` for EVERY row
   * (created/updated/deleted alike), even though only 'deleted' events read it — so a
   * batch of up to 500 rows could pull the full new content of every changed page out of
   * D1 into the Worker's memory. That never showed up in the HTTP response itself (a
   * WikiChangeEvent never serializes `diff`), so the regression test has to look at what
   * comes back from D1, not at the JSON sent to the client: it wraps ctx.db to record
   * every row D1 hands back during a real listWikiChanges call and asserts a
   * deliberately huge 'updated'-row diff never appears in any of them.
   */
  ["list_wiki_changes never pulls a non-deleted row's full diff out of D1 (PROJ-869)", limitD1ChangeProjection],
  ["list_wiki_changes reports a deleted page's slug/title even though the row is gone", retainDeletedPageIdentity],
  /*
   * PROJ-526: a cascade delete only records one activity row (for the root), so a
   * poller building a local mirror needs the descendant ids surfaced on that one event
   * to evict them too — otherwise they never get told the descendants also vanished.
   */
  ["list_wiki_changes surfaces deletedPageIds on a cascade delete's root event", reportCascadeIds],
  ["list_wiki_changes hides changes to a project-scoped page the caller can't see", filterInaccessibleChanges],
  [
    'list_wiki_changes watchedOnly=true narrows to watched pages, including via a subtree watch',
    narrowToWatchedChanges,
  ],
  [
    'covers MCP: watch_wiki_page / list_wiki_watches / list_wiki_changes mirror the REST behavior',
    async (): Promise<void> => {
      const { createPage, slug, token, workspaceId } = await seedWikiWatcherScenario()
      /*
       * Several MCP calls back-to-back would otherwise trip the same per-token rate
       * limit that req() clears for REST calls above.
       */
      const mcp = async function mcp<T>(name: string, args?: unknown): Promise<JsonRpcError | JsonRpcResult<T>> {
        await resetRateLimits()
        return mcpCall<T>(workspaceId, { arguments: args, name }, authHeaders(token, slug))
      }

      /*
       * Captured before createPage — since is exclusive and page creation's own
       * activity row must land after this cutoff, not before it (a slow full-suite
       * run can otherwise push several real seconds between here and list_wiki_changes).
       */
      const t0 = currentEpochSeconds() - 1
      const page = await createPage('mcp-watch', 'MCP Watch', 'content')

      const watchRes = await mcp('watch_wiki_page', { slug: page.slug })

      expect(isMcpError(watchRes)).toBe(false)

      const watches = mcpData(await mcp('list_wiki_watches'), WikiPageLinks)

      expect(watches.some((watch) => watch.pageId === page.id)).toBe(true)

      const unwatchRes = await mcp('unwatch_wiki_page', { slug: page.slug })

      expect(isMcpError(unwatchRes)).toBe(false)

      const watchesAfter = mcpData(await mcp('list_wiki_watches'), WikiPageLinks)

      expect(watchesAfter.some((watch) => watch.pageId === page.id)).toBe(false)

      const changes = mcpData(
        await mcp('list_wiki_changes', { since: t0 }),
        Schema.Struct({
          items: Schema.Array(WikiChangeItem).pipe(Schema.mutable),
          next: Schema.String,
        }),
      )

      expect(changes.items).toContainEqual(expect.objectContaining({ pageId: page.id, action: 'created' }))
    },
  ],
]

/*
 * PROJ-493 (R11): watch/unwatch per page or subtree, per-user notifications, and the
 * list_wiki_changes delta feed.
 */
describe('wiki watchers + list_wiki_changes (PROJ-493)', () => {
  test.for(watchChangesCases)('%s', async ([, run]) => {
    expect.hasAssertions()

    await run()
  })
})
