import { Predicate, Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { listWikiChanges } from '#commands/wiki-watchers.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedUser, seedFixture, authHeaders, seedMember, seedToken, seedProject, seedGroupGrant } from './helpers.ts'
import type { JsonRpcError, JsonRpcResult } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { readNativeJson, IdAndSlugResponse } from './response-json.ts'
import { resetRateLimitAndFetch, mcpCall, isMcpError, mcpData } from './wiki-api-fixture.ts'

/*
 * PROJ-869: wraps a D1Database so every row a `.all()`/`.first()`/`.raw()` call resolves
 * with is pushed into `captured` — used to inspect what actually came back over the D1
 * binding from a service call, since a service's return value (here, WikiChangeEvent)
 * can hide a regression that already happened one layer down (the full row read out of
 * D1). drizzle-orm's D1 driver uses `.raw()` (not `.all()`) whenever a query selects a
 * custom field shape — which is exactly what listWikiChanges' select does — so all three
 * read methods need to be captured, not just `.all()`.
 */
const wrapD1CapturingReads = function wrapD1CapturingReads(db: D1Database, captured: unknown[]): D1Database {
  const READ_METHODS = new Set(['all', 'first', 'raw'])
  return new Proxy(db, {
    get(dbTarget, dbProp, dbReceiver): unknown {
      if (dbProp === 'prepare') {
        return (sql: string) => {
          const stmt = Reflect.get(dbTarget, 'prepare', dbReceiver).call(dbTarget, sql)
          return new Proxy(stmt, {
            get(stmtTarget, stmtProp, stmtReceiver): unknown {
              if (stmtProp === 'bind') {
                return (...args: unknown[]) => {
                  const bound = Reflect.get(stmtTarget, 'bind', stmtReceiver).call(stmtTarget, ...args)
                  return new Proxy(bound, {
                    get(boundTarget, boundProp, boundReceiver): unknown {
                      const orig: unknown = Reflect.get(boundTarget, boundProp, boundReceiver)
                      if (!Predicate.isFunction(orig)) {
                        return orig
                      }
                      if (Predicate.isString(boundProp) && READ_METHODS.has(boundProp)) {
                        return async (...queryArgs: unknown[]) => {
                          const result: unknown = await orig.apply(boundTarget, queryArgs)
                          if (boundProp === 'all') {
                            if (!Predicate.hasProperty(result, 'results')) {
                              assert.fail('D1 all response requires results')
                            }
                            captured.push(result.results)
                          } else {
                            captured.push(result)
                          }
                          return result
                        }
                      }
                      return orig.bind(boundTarget)
                    },
                  })
                }
              }
              const orig: unknown = Reflect.get(stmtTarget, stmtProp, stmtReceiver)
              return Predicate.isFunction(orig) ? orig.bind(stmtTarget) : orig
            },
          })
        }
      }
      const orig: unknown = Reflect.get(dbTarget, dbProp, dbReceiver)
      return Predicate.isFunction(orig) ? orig.bind(dbTarget) : orig
    },
  })
}

const WikiChangeItem = Schema.Struct({ action: Schema.String, pageId: Schema.String })

const NullableSlug = Schema.Union([Schema.String, Schema.Null])

const WikiPageLinks = Schema.Array(Schema.Struct({ pageId: Schema.String })).pipe(Schema.mutable)

type WikiWatcherScenario = Readonly<{
  createPage: (
    pageSlug: string,
    title: string,
    content?: string | { content: string; parentId: string },
  ) => Promise<{ id: string; slug: string }>
  notifications: (watcherToken: string, query?: string) => Promise<typeof ApiResults.apiListWikiNotifications.Type>
  seedWatcher: (role?: string) => Promise<Readonly<{ token: string; user: Awaited<ReturnType<typeof seedUser>> }>>
  slug: string
  token: string
  userId: string
  workspaceId: string
}>

const seedWikiWatcherScenario = async function seedWikiWatcherScenario(): Promise<WikiWatcherScenario> {
  /*
   * Admin: several tests (cascade delete, delta-delete) delete workspace-level
   * pages, which requireWikiDelete restricts to admin/owner.
   */
  const fixture = await seedFixture({ role: 'admin' })
  const { token } = fixture
  const userId = fixture.user.id
  const { slug } = fixture.workspace
  const workspaceId = fixture.workspace.id

  const createPage = async function createPage(
    pageSlug: string,
    title: string,
    content: string | { content: string; parentId: string } = '',
  ): Promise<{ id: string; slug: string }> {
    const res = await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ ...(Predicate.isString(content) ? { content } : content), slug: pageSlug, title }),
      ),
    )
    expect(res.status).toBe(201)
    return readNativeJson(res, IdAndSlugResponse)
  }

  const seedWatcher = async function seedWatcher(role = 'member'): ReturnType<WikiWatcherScenario['seedWatcher']> {
    const uuid = await runTestEffect(fixtureUuid)
    const user = await seedUser(`watcher-${uuid.slice(0, 8)}@example.com`)
    await seedMember(workspaceId, user.id, role)
    const watcherToken = await seedToken(workspaceId, user.id)
    return { user, token: watcherToken }
  }

  const notifications = async function notifications(
    watcherToken: string,
    query = '',
  ): ReturnType<WikiWatcherScenario['notifications']> {
    const res = await resetRateLimitAndFetch(`http://localhost/api/wiki/notifications${query}`, {
      headers: authHeaders(watcherToken, slug),
    })
    expect(res.status).toBe(200)
    return readNativeJson(res, ApiResults.apiListWikiNotifications)
  }

  return { createPage, notifications, seedWatcher, slug, token, userId, workspaceId }
}

/*
 * PROJ-493 (R11): watch/unwatch per page or subtree, per-user notifications, and the
 * list_wiki_changes delta feed.
 */
describe('wiki watchers + list_wiki_changes (PROJ-493)', () => {
  test('covers REST: watch/unwatch a page, watching again upserts the subtree flag instead of duplicating', async () => {
    const { createPage, slug, token } = await seedWikiWatcherScenario()
    const page = await createPage('watch-me', 'Watch Me', 'content')

    const watchRes = await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${page.slug}/watch`,
      requestOptionsWithBody('POST', authHeaders(token, slug), JSON.stringify({ subtree: false })),
    )
    expect(watchRes.status).toBe(200)

    const watchesResponse = await resetRateLimitAndFetch('http://localhost/api/wiki/watches', {
      headers: authHeaders(token, slug),
    })
    const watches = await readNativeJson(watchesResponse, ApiResults.apiListWikiWatches)
    const initial = watches.filter((watch) => watch.pageId === page.id)
    expect(initial).toHaveLength(1)
    expect(initial[0]).toMatchObject({ pageId: page.id, subtree: false })

    // Watching the same page again with a different subtree flag upserts, not duplicates.
    await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${page.slug}/watch`,
      requestOptionsWithBody('POST', authHeaders(token, slug), JSON.stringify({ subtree: true })),
    )
    const updatedWatchesResponse = await resetRateLimitAndFetch('http://localhost/api/wiki/watches', {
      headers: authHeaders(token, slug),
    })
    const updatedWatches = await readNativeJson(updatedWatchesResponse, ApiResults.apiListWikiWatches)
    expect(updatedWatches.filter((watch) => watch.pageId === page.id)).toHaveLength(1)
    expect(updatedWatches.find((watch) => watch.pageId === page.id)?.subtree).toBe(true)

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
  })

  test('a direct watcher is notified when someone else edits the page, never for their own edit', async () => {
    const { createPage, notifications, seedWatcher, slug, token, userId } = await seedWikiWatcherScenario()
    const page = await createPage('direct-watch', 'Direct Watch', 'content')
    const watcher = await seedWatcher()
    await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${page.slug}/watch`,
      requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({})),
    )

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
  })

  test('unwatching stops further notifications', async () => {
    const { createPage, notifications, seedWatcher, slug, token } = await seedWikiWatcherScenario()
    const page = await createPage('unwatch-stop', 'Unwatch Stop', 'content')
    const watcher = await seedWatcher()
    await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${page.slug}/watch`,
      requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({})),
    )
    await resetRateLimitAndFetch(`http://localhost/api/wiki/${page.slug}/watch`, {
      headers: authHeaders(watcher.token, slug),
      method: 'DELETE',
    })
    await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${page.slug}`,
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'after unwatch' })),
    )
    await expect(notifications(watcher.token)).resolves.toStrictEqual([])
  })

  test('subtree watch covers a page created now under it AND a later edit to that descendant', async () => {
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
  })

  test("a direct-only (non-subtree) watch on the parent does NOT notify for a descendant's changes", async () => {
    const { createPage, notifications, seedWatcher, slug } = await seedWikiWatcherScenario()
    const parent = await createPage('parent-narrow', 'Parent Narrow', 'content')
    const watcher = await seedWatcher()
    await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${parent.slug}/watch`,
      requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({ subtree: false })),
    )
    await createPage('child-narrow', 'Child Narrow', { content: 'child', parentId: parent.id })
    await expect(notifications(watcher.token)).resolves.toStrictEqual([])
  })

  test('template pages never generate watcher notifications', async () => {
    const { createPage, notifications, seedWatcher, slug, token } = await seedWikiWatcherScenario()
    const page = await createPage('watch-template', 'Watch Template', '---\ntemplate: true\n---\nbody')
    const watcher = await seedWatcher()
    await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${page.slug}/watch`,
      requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({})),
    )
    await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${page.slug}`,
      requestOptionsWithBody(
        'PUT',
        authHeaders(token, slug),
        JSON.stringify({ content: '---\ntemplate: true\n---\nedited' }),
      ),
    )
    await expect(notifications(watcher.token)).resolves.toStrictEqual([])
  })

  test("a cascade delete generates a single 'deleted' notification for the root, not one per descendant", async () => {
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
  })

  test('a cascade delete notifies someone watching a DESCENDANT directly, and clears their watch row', async () => {
    const { createPage, notifications, seedWatcher, slug, token } = await seedWikiWatcherScenario()
    const parent = await createPage('cascade-root', 'Cascade Root', 'content')
    const child = await createPage('cascade-kid', 'Cascade Kid', { content: 'child', parentId: parent.id })
    const watcher = await seedWatcher()
    await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${child.slug}/watch`,
      requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({})),
    )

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
  })

  test('a cascade undelete notifies someone watching a DESCENDANT (PROJ-496: symmetric with cascade delete)', async () => {
    const { createPage, notifications, seedWatcher, slug, token } = await seedWikiWatcherScenario()
    const parent = await createPage('cascade-restore-root', 'Cascade Restore Root', 'content')
    const child = await createPage('cascade-restore-kid', 'Cascade Restore Kid', {
      content: 'child',
      parentId: parent.id,
    })
    const watcher = await seedWatcher()
    await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${child.slug}/watch`,
      requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({})),
    )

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
  })

  test('unreadOnly=false / watchedOnly=false are honored as false, not coerced true', async () => {
    const { createPage, notifications, seedWatcher, slug, token } = await seedWikiWatcherScenario()
    const page = await createPage('bool-param', 'Bool Param', 'content')
    const watcher = await seedWatcher()
    await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${page.slug}/watch`,
      requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({})),
    )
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
      changes: Schema.Array(Schema.Struct({ slug: NullableSlug })).pipe(Schema.mutable),
    })
    const body = await readNativeJson(res, bodyShape)
    expect(body.changes.map((change) => change.slug)).toContain('bool-unwatched')
  })

  test('mark_wiki_notifications_read: by explicit ids, then all:true', async () => {
    const { createPage, notifications, seedWatcher, slug, token } = await seedWikiWatcherScenario()
    const page = await createPage('read-flag', 'Read Flag', 'content')
    const watcher = await seedWatcher()
    await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${page.slug}/watch`,
      requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({})),
    )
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
  })

  test("list_wiki_changes: since is exclusive, nextSince advances, default scope isn't watched-only", async () => {
    const { createPage, slug, token } = await seedWikiWatcherScenario()
    const t0 = currentEpochSeconds() - 1
    const page = await createPage('delta-doc', 'Delta Doc', 'content')

    const res = await resetRateLimitAndFetch(`http://localhost/api/wiki/changes?since=${t0}`, {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(200)
    const bodyShape = Schema.Struct({
      changes: Schema.Array(WikiChangeItem).pipe(Schema.mutable),
      nextSince: Schema.Number,
    })
    const body = await readNativeJson(res, bodyShape)
    expect(body.changes).toContainEqual(expect.objectContaining({ pageId: page.id, action: 'created' }))
    expect(body.nextSince).toBeGreaterThanOrEqual(t0)

    const emptyResponse = await resetRateLimitAndFetch(`http://localhost/api/wiki/changes?since=${body.nextSince}`, {
      headers: authHeaders(token, slug),
    })
    const empty = await readNativeJson(
      emptyResponse,
      Schema.Struct({ changes: Schema.Array(Schema.Unknown).pipe(Schema.mutable) }),
    )
    expect(empty.changes).toStrictEqual([])
  })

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
  test("list_wiki_changes never pulls a non-deleted row's full diff out of D1 (PROJ-869)", async () => {
    const { createPage, userId, workspaceId } = await seedWikiWatcherScenario()
    const page = await createPage('delta-size', 'Delta Size', 'seed')
    const bigContent = 'x'.repeat(50_000)
    const t0 = currentEpochSeconds() - 1
    /*
     * Simulate an 'updated' activity row still carrying a large diff (either legacy
     * data predating the 0064 migration, or a future regression that reintroduces
     * storing full content) — the row-fetch guard must exclude it regardless of how it
     * got there.
     */
    await env.DB.prepare(
      `INSERT INTO activity (id, workspace_id, entity_type, entity_id, actor_id, action, diff, created_at)
			 VALUES (?, ?, 'wiki_page', ?, ?, 'updated', ?, ?)`,
    )
      .bind(
        await runTestEffect(fixtureUuid),
        workspaceId,
        page.id,
        userId,
        JSON.stringify({ content: bigContent }),
        currentEpochSeconds(),
      )
      .run()

    const captured: unknown[] = []
    const wrappedDb = wrapD1CapturingReads(env.DB, captured)

    await listWikiChanges(
      fieldsInOrder([
        ['db', wrappedDb],
        ['kv', env.KV],
        ['r2', env.R2],
        ['workspaceId', workspaceId],
        ['userId', userId],
        ['role', 'admin'],
      ]),
      fieldsInOrder([
        ['since', t0],
        ['limit', 50],
      ]),
    )

    const capturedText = JSON.stringify(captured)
    expect(captured.length).toBeGreaterThan(0)
    expect(capturedText.length).toBeGreaterThan(0)
    expect(capturedText).not.toContain(bigContent)
  })

  test("list_wiki_changes reports a deleted page's slug/title even though the row is gone", async () => {
    const { createPage, slug, token } = await seedWikiWatcherScenario()
    const t0 = currentEpochSeconds() - 1
    const page = await createPage('delta-delete', 'Delta Delete', 'content')
    await resetRateLimitAndFetch(`http://localhost/api/wiki/${page.slug}`, {
      headers: authHeaders(token, slug),
      method: 'DELETE',
    })

    const wikiResponse = await resetRateLimitAndFetch(`http://localhost/api/wiki/changes?since=${t0}`, {
      headers: authHeaders(token, slug),
    })
    const body = await readNativeJson(wikiResponse, ApiResults.apiListWikiChanges)
    const deleteEvent = body.changes.find((change) => change.action === 'deleted')
    expect(deleteEvent).toMatchObject({ slug: 'delta-delete', title: 'Delta Delete' })
  })

  /*
   * PROJ-526: a cascade delete only records one activity row (for the root), so a
   * poller building a local mirror needs the descendant ids surfaced on that one event
   * to evict them too — otherwise they never get told the descendants also vanished.
   */
  test("list_wiki_changes surfaces deletedPageIds on a cascade delete's root event", async () => {
    const { createPage, slug, token } = await seedWikiWatcherScenario()
    const t0 = currentEpochSeconds() - 1
    const parent = await createPage('delta-cascade-parent', 'Delta Cascade Parent', 'content')
    const child = await createPage('delta-cascade-child', 'Delta Cascade Child', {
      content: 'child',
      parentId: parent.id,
    })

    const delRes = await resetRateLimitAndFetch(`http://localhost/api/wiki/${parent.slug}?cascade=true`, {
      headers: authHeaders(token, slug),
      method: 'DELETE',
    })
    expect(delRes.status).toBe(200)

    const wikiResponse = await resetRateLimitAndFetch(`http://localhost/api/wiki/changes?since=${t0}`, {
      headers: authHeaders(token, slug),
    })
    const body = await readNativeJson(wikiResponse, ApiResults.apiListWikiChanges)
    const deleteEvent = body.changes.find((change) => change.action === 'deleted' && change.pageId === parent.id)
    expect(deleteEvent?.deletedPageIds?.toSorted()).toStrictEqual([child.id, parent.id].toSorted())

    // Non-cascade events (e.g. the earlier "created" events) carry no deletedPageIds.
    const createdEvent = body.changes.find((change) => change.action === 'created' && change.pageId === parent.id)
    expect(Predicate.isNullish(createdEvent?.deletedPageIds)).toBe(true)
  })

  test("list_wiki_changes hides changes to a project-scoped page the caller can't see", async () => {
    const { seedWatcher, slug, token, userId, workspaceId } = await seedWikiWatcherScenario()
    const uuid = await runTestEffect(fixtureUuid)
    const project = await seedProject(workspaceId, `PRJ${uuid.slice(0, 4)}`)
    await seedGroupGrant(workspaceId, userId, project.id)
    const t0 = currentEpochSeconds() - 1

    const created = await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ title: 'Restricted', content: 'secret', projectId: project.id, slug: 'restricted-delta' }),
      ),
    )
    expect(created.status).toBe(201)

    // A workspace viewer with no grant on `project` shouldn't see this change.
    const outsider = await seedWatcher('viewer')
    const wikiResponse = await resetRateLimitAndFetch(`http://localhost/api/wiki/changes?since=${t0}`, {
      headers: authHeaders(outsider.token, slug),
    })
    const body = await readNativeJson(wikiResponse, ApiResults.apiListWikiChanges)
    expect(body.changes.some((change) => change.slug === 'restricted-delta')).toBe(false)

    // The grantee (the creator) does see it.
    const ownBodyResponse = await resetRateLimitAndFetch(`http://localhost/api/wiki/changes?since=${t0}`, {
      headers: authHeaders(token, slug),
    })
    const ownBody = await readNativeJson(ownBodyResponse, ApiResults.apiListWikiChanges)
    expect(ownBody.changes.some((change) => change.slug === 'restricted-delta')).toBe(true)
  })

  test('list_wiki_changes watchedOnly=true narrows to watched pages, including via a subtree watch', async () => {
    const { createPage, seedWatcher, slug, token } = await seedWikiWatcherScenario()
    const parent = await createPage('watched-scope-parent', 'Watched Scope Parent', 'content')
    const other = await createPage('unwatched-scope', 'Unwatched Scope', 'content')
    const watcher = await seedWatcher()
    await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${parent.slug}/watch`,
      requestOptionsWithBody('POST', authHeaders(watcher.token, slug), JSON.stringify({ subtree: true })),
    )

    const child = await createPage('watched-scope-child', 'Watched Scope Child', {
      content: 'child',
      parentId: parent.id,
    })
    await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${other.slug}`,
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v2' })),
    )

    const wikiResponse = await resetRateLimitAndFetch('http://localhost/api/wiki/changes?since=0&watchedOnly=true', {
      headers: authHeaders(watcher.token, slug),
    })
    const body = await readNativeJson(wikiResponse, ApiResults.apiListWikiChanges)
    const pageIds = body.changes.map((change) => change.pageId)
    expect(pageIds).toContain(child.id)
    expect(pageIds).not.toContain(other.id)
  })

  test('covers MCP: watch_wiki_page / list_wiki_watches / list_wiki_changes mirror the REST behavior', async () => {
    const { createPage, slug, token, workspaceId } = await seedWikiWatcherScenario()
    /*
     * Several MCP calls back-to-back would otherwise trip the same per-token rate
     * limit that req() clears for REST calls above.
     */
    const mcp = async function mcp<T>(name: string, args: unknown): Promise<JsonRpcError | JsonRpcResult<T>> {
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

    const watches = mcpData(await mcp('list_wiki_watches', {}), WikiPageLinks)
    expect(watches.some((watch) => watch.pageId === page.id)).toBe(true)

    const unwatchRes = await mcp('unwatch_wiki_page', { slug: page.slug })
    expect(isMcpError(unwatchRes)).toBe(false)
    const watchesAfter = mcpData(await mcp('list_wiki_watches', {}), WikiPageLinks)
    expect(watchesAfter.some((watch) => watch.pageId === page.id)).toBe(false)

    const changes = mcpData(
      await mcp('list_wiki_changes', { since: t0 }),
      Schema.Struct({
        items: Schema.Array(WikiChangeItem).pipe(Schema.mutable),
        next: Schema.String,
      }),
    )
    expect(changes.items).toContainEqual(expect.objectContaining({ pageId: page.id, action: 'created' }))
  })
})
