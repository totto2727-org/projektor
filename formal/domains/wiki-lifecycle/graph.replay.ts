import { describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { IdAndSlugResponse, JsonListResponse, readNativeJson } from '#api/test/response-json.ts'
import { resetRateLimitAndFetch } from '#api/test/wiki-api-fixture.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { currentEpochSeconds, SECONDS_PER_DAY } from '#contracts/time.ts'

import {
  API,
  emitObserved,
  expectMcpOk,
  expectStatus,
  ONE,
  seedAdminAndCollaborator,
  sendJsonAndExpect,
  ZERO,
} from './replay-helpers.ts'
import type { ActorFixture } from './replay-helpers.ts'

const SCENARIO = 'graph-links-watch-fts-purge'
const TARGET_TITLE = 'Graph Target'
const TARGET_SLUG = 'graph-target-page'
const SOURCE_SLUG = 'graph-source-page'
const UNIQUE_TOKEN = 'zxqgraphsearchtoken'
const EXPIRED_TRASH_DAYS = 31
const EXPIRED_TRASH_SECONDS = EXPIRED_TRASH_DAYS * SECONDS_PER_DAY

const runLinkAndSearchSetup = async function runLinkAndSearchSetup(admin: ActorFixture): Promise<string> {
  await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/wiki`,
    headers: admin.headers,
    body: { title: 'Graph Source', slug: SOURCE_SLUG, content: `Link to [[${TARGET_TITLE}]]` },
    expectedStatus: HTTP_CREATED,
  })
  emitObserved({
    spec: 'WikiGraph',
    scenario: SCENARIO,
    action: { name: 'setSourceLink', params: { linked: true } },
    observed: { sourceLinksTarget: true, targetState: 'Absent', lastOp: 'LinkSource' },
  })
  const brokenRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/broken-links`, { headers: admin.headers }),
    HTTP_OK,
  )
  const brokenBefore = await readNativeJson(brokenRes, ApiResults.apiListBrokenWikiLinks)
  expect(brokenBefore.some((item) => item.targetTitle === TARGET_TITLE)).toBe(true)

  const targetRes = await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/wiki`,
    headers: admin.headers,
    body: { title: TARGET_TITLE, slug: TARGET_SLUG, content: `Body with ${UNIQUE_TOKEN}` },
    expectedStatus: HTTP_CREATED,
  })
  const target = await readNativeJson(targetRes, IdAndSlugResponse)
  const backlinksRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/${TARGET_SLUG}/backlinks`, { headers: admin.headers }),
    HTTP_OK,
  )
  const backlinks = await readNativeJson(backlinksRes, ApiResults.apiGetWikiBacklinks)
  expect(backlinks.some((row) => row.slug === SOURCE_SLUG)).toBe(true)

  const searchRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/search?q=${UNIQUE_TOKEN}`, { headers: admin.headers }),
    HTTP_OK,
  )
  const searchLive = await readNativeJson(searchRes, ApiResults.apiSearchWiki)
  expect(searchLive.some((item) => item.slug === TARGET_SLUG)).toBe(true)
  emitObserved({
    spec: 'WikiGraph',
    scenario: SCENARIO,
    action: { name: 'createTarget', params: { templateFlag: false } },
    observed: { targetState: 'Live', isTemplate: false, lastOp: 'CreateTarget' },
  })
  return target.id
}

const runWatchAndNotificationFlow = async function runWatchAndNotificationFlow(
  admin: ActorFixture,
  collaborator: ActorFixture,
): Promise<void> {
  await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/wiki/${TARGET_SLUG}/watch`,
    headers: admin.headers,
    body: { subtree: false },
    expectedStatus: HTTP_OK,
  })
  emitObserved({
    spec: 'WikiGraph',
    scenario: SCENARIO,
    action: { name: 'setWatch', params: { enabled: true } },
    observed: { watching: true, lastOp: 'Watch' },
  })
  const watchesRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/watches`, { headers: admin.headers }),
    HTTP_OK,
  )
  await readNativeJson(watchesRes, JsonListResponse)

  await sendJsonAndExpect({
    method: 'PUT',
    url: `${API}/wiki/${TARGET_SLUG}`,
    headers: admin.headers,
    body: { content: `Self edit ${UNIQUE_TOKEN}` },
    expectedStatus: HTTP_OK,
  })
  const notifSelfRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/notifications?unreadOnly=true`, { headers: admin.headers }),
    HTTP_OK,
  )
  const notifSelf = await readNativeJson(notifSelfRes, ApiResults.apiListWikiNotifications)
  expect(notifSelf.length).toBe(ZERO)
  emitObserved({
    spec: 'WikiGraph',
    scenario: SCENARIO,
    action: { name: 'editTarget', params: { editor: 'Watcher' } },
    observed: { unreadNotification: false, lastOp: 'SelfEdit' },
  })

  await sendJsonAndExpect({
    method: 'PUT',
    url: `${API}/wiki/${TARGET_SLUG}`,
    headers: collaborator.headers,
    body: { content: `Collab edit ${UNIQUE_TOKEN}` },
    expectedStatus: HTTP_OK,
  })
  const notifCollabRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/notifications?unreadOnly=true`, { headers: admin.headers }),
    HTTP_OK,
  )
  const notifCollab = await readNativeJson(notifCollabRes, ApiResults.apiListWikiNotifications)
  expect(notifCollab.length).toBeGreaterThanOrEqual(ONE)
  emitObserved({
    spec: 'WikiGraph',
    scenario: SCENARIO,
    action: { name: 'editTarget', params: { editor: 'Collaborator' } },
    observed: { unreadNotification: true, lastOp: 'CollabEdit' },
  })
}

const runReadAndUnwatch = async function runReadAndUnwatch(admin: ActorFixture): Promise<void> {
  await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/wiki/notifications/read`,
    headers: admin.headers,
    body: { all: true },
    expectedStatus: HTTP_OK,
  })
  emitObserved({
    spec: 'WikiGraph',
    scenario: SCENARIO,
    action: { name: 'markNotificationsRead', params: {} },
    observed: { unreadNotification: false, lastOp: 'MarkRead' },
  })

  await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/${TARGET_SLUG}/watch`, { method: 'DELETE', headers: admin.headers }),
    HTTP_OK,
  )
  emitObserved({
    spec: 'WikiGraph',
    scenario: SCENARIO,
    action: { name: 'setWatch', params: { enabled: false } },
    observed: { watching: false, lastOp: 'Unwatch' },
  })

  await expectStatus(resetRateLimitAndFetch(`${API}/wiki/changes?since=0`, { headers: admin.headers }), HTTP_OK)
  await expectStatus(resetRateLimitAndFetch(`${API}/wiki/templates`, { headers: admin.headers }), HTTP_OK)
  await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/wiki/backfill-links`,
    headers: admin.headers,
    body: {},
    expectedStatus: HTTP_OK,
  })
}

const runTrashAndPurge = async function runTrashAndPurge(admin: ActorFixture, targetId: string): Promise<void> {
  await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/${TARGET_SLUG}`, { method: 'DELETE', headers: admin.headers }),
    HTTP_OK,
  )
  const searchTrashedRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/search?q=${UNIQUE_TOKEN}`, { headers: admin.headers }),
    HTTP_OK,
  )
  const searchTrashed = await readNativeJson(searchTrashedRes, ApiResults.apiSearchWiki)
  expect(searchTrashed.some((item) => item.slug === TARGET_SLUG)).toBe(false)
  emitObserved({
    spec: 'WikiGraph',
    scenario: SCENARIO,
    action: { name: 'trashTarget', params: {} },
    observed: { targetState: 'Trashed', watching: false, trashExpired: false, lastOp: 'TrashTarget' },
  })

  const earlyPurgeRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/purge-trash`, { method: 'POST', headers: admin.headers }),
    HTTP_OK,
  )
  const earlyPurge = await readNativeJson(earlyPurgeRes, ApiResults.apiPurgeExpiredWikiPages)
  expect(earlyPurge.purgedCount).toBe(ZERO)
  emitObserved({
    spec: 'WikiGraph',
    scenario: SCENARIO,
    action: { name: 'purgeTrash', params: {} },
    observed: { targetState: 'Trashed', trashExpired: false, lastOp: 'Purge' },
  })

  await env.DB.prepare('UPDATE wiki_pages SET deleted_at = ? WHERE id = ?')
    .bind(currentEpochSeconds() - EXPIRED_TRASH_SECONDS, targetId)
    .run()
  emitObserved({
    spec: 'WikiGraph',
    scenario: SCENARIO,
    action: { name: 'expireTrash', params: {} },
    observed: { targetState: 'Trashed', trashExpired: true, lastOp: 'ExpireTrash' },
  })

  const finalPurgeRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/purge-trash`, { method: 'POST', headers: admin.headers }),
    HTTP_OK,
  )
  const finalPurge = await readNativeJson(finalPurgeRes, ApiResults.apiPurgeExpiredWikiPages)
  expect(finalPurge.purgedIds).toContain(targetId)
  emitObserved({
    spec: 'WikiGraph',
    scenario: SCENARIO,
    action: { name: 'purgeTrash', params: {} },
    observed: { targetState: 'Purged', trashExpired: false, lastOp: 'Purge' },
  })
}

const runMcpGraphParity = async function runMcpGraphParity(admin: ActorFixture): Promise<void> {
  await expectMcpOk(admin, { name: 'get_backlinks', arguments: { slug: SOURCE_SLUG } })
  await expectMcpOk(admin, { name: 'list_broken_wiki_links', arguments: {} })
  await expectMcpOk(admin, { name: 'backfill_wiki_links', arguments: {} })
  await expectMcpOk(admin, { name: 'watch_wiki_page', arguments: { slug: SOURCE_SLUG, subtree: false } })
  await expectMcpOk(admin, { name: 'list_wiki_watches', arguments: {} })
  await expectMcpOk(admin, { name: 'unwatch_wiki_page', arguments: { slug: SOURCE_SLUG } })
  await expectMcpOk(admin, { name: 'list_wiki_notifications', arguments: {} })
  await expectMcpOk(admin, { name: 'mark_wiki_notifications_read', arguments: { all: true } })
  await expectMcpOk(admin, { name: 'list_wiki_changes', arguments: { since: ZERO } })
  await expectMcpOk(admin, { name: 'search_wiki', arguments: { query: 'Graph' } })
  await expectMcpOk(admin, { name: 'list_wiki_templates', arguments: {} })
  await expectMcpOk(admin, { name: 'purge_wiki_trash', arguments: {} })
}

describe('WikiGraph FSL conformance against native D1, REST API, and MCP', () => {
  test('replays backlinks, broken links, watch notifications, FTS search, templates, purge, and MCP parity', async () => {
    expect.hasAssertions()
    const { admin, collaborator } = await seedAdminAndCollaborator()
    const targetId = await runLinkAndSearchSetup(admin)
    await runWatchAndNotificationFlow(admin, collaborator)
    await runReadAndUnwatch(admin)
    await runTrashAndPurge(admin, targetId)
    await runMcpGraphParity(admin)
  })
})
