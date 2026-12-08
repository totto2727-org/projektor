import { expect } from '@effect/vitest'
import { Number, Predicate, Schema, String } from 'effect'

import { listWikiChanges } from '#commands/wiki-watchers.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedProject, seedGroupGrant } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'
import { resetRateLimitAndFetch } from './wiki-api-fixture.ts'
import { seedWikiWatcherScenario, WikiChangeItem, wrapD1CapturingReads } from './wiki-api-watch-fixture.ts'

const emptyLength = 0

const oversizedDiffLength = 50_000
const changeFeedLimit = 50
const projectSuffixLength = 4

export const advanceChangeCursor = async (): Promise<void> => {
  const { createPage, slug, token } = await seedWikiWatcherScenario()
  const t0 = Number.decrement(currentEpochSeconds())
  const page = await createPage('delta-doc', 'Delta Doc', 'content')

  const res = await resetRateLimitAndFetch(`http://localhost/api/wiki/changes?since=${t0}`, {
    headers: authHeaders(token, slug),
  })
  expect(res.status).toBe(HTTP_OK)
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
}

export const limitD1ChangeProjection = async (): Promise<void> => {
  const { createPage, userId, workspaceId } = await seedWikiWatcherScenario()
  const page = await createPage('delta-size', 'Delta Size', 'seed')
  const bigContent = 'x'.repeat(oversizedDiffLength)
  const t0 = Number.decrement(currentEpochSeconds())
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

  await runTestEffect(
    listWikiChanges(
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
        ['limit', changeFeedLimit],
      ]),
    ),
  )

  const capturedText = JSON.stringify(captured)
  expect(captured).not.toHaveLength(emptyLength)
  expect(capturedText).not.toHaveLength(emptyLength)
  expect(capturedText).not.toContain(bigContent)
}

export const retainDeletedPageIdentity = async (): Promise<void> => {
  const { createPage, slug, token } = await seedWikiWatcherScenario()
  const t0 = Number.decrement(currentEpochSeconds())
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
}

export const reportCascadeIds = async (): Promise<void> => {
  const { createPage, slug, token } = await seedWikiWatcherScenario()
  const t0 = Number.decrement(currentEpochSeconds())
  const parent = await createPage('delta-cascade-parent', 'Delta Cascade Parent', 'content')
  const child = await createPage('delta-cascade-child', 'Delta Cascade Child', {
    content: 'child',
    parentId: parent.id,
  })

  const delRes = await resetRateLimitAndFetch(`http://localhost/api/wiki/${parent.slug}?cascade=true`, {
    headers: authHeaders(token, slug),
    method: 'DELETE',
  })
  expect(delRes.status).toBe(HTTP_OK)

  const wikiResponse = await resetRateLimitAndFetch(`http://localhost/api/wiki/changes?since=${t0}`, {
    headers: authHeaders(token, slug),
  })
  const body = await readNativeJson(wikiResponse, ApiResults.apiListWikiChanges)
  const parentChanges = body.changes.filter((change) => change.pageId === parent.id)
  const deleteEvent = parentChanges.find((change) => change.action === 'deleted')
  expect(deleteEvent?.deletedPageIds?.toSorted()).toStrictEqual([child.id, parent.id].toSorted())

  // Non-cascade events (e.g. the earlier "created" events) carry no deletedPageIds.
  const createdEvent = parentChanges.find((change) => change.action === 'created')
  expect(Predicate.isNullish(createdEvent?.deletedPageIds)).toBe(true)
}

export const filterInaccessibleChanges = async (): Promise<void> => {
  const { seedWatcher, slug, token, userId, workspaceId } = await seedWikiWatcherScenario()
  const uuid = await runTestEffect(fixtureUuid)
  const project = await seedProject(workspaceId, `PRJ${String.takeLeft(uuid, projectSuffixLength)}`)
  await seedGroupGrant(workspaceId, userId, project.id)
  const t0 = Number.decrement(currentEpochSeconds())

  const created = await resetRateLimitAndFetch(
    'http://localhost/api/wiki',
    requestOptionsWithBody(
      'POST',
      authHeaders(token, slug),
      JSON.stringify({ title: 'Restricted', content: 'secret', projectId: project.id, slug: 'restricted-delta' }),
    ),
  )
  expect(created.status).toBe(HTTP_CREATED)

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
}

export const narrowToWatchedChanges = async (): Promise<void> => {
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
}
