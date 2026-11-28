import { Predicate, Schema, String } from 'effect'
import { expect } from 'vite-plus/test'

import { HTTP_FORBIDDEN, HTTP_OK } from '#contracts/http-status.ts'
import { currentEpochSeconds, SECONDS_PER_DAY } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedUser, seedMember, seedToken, authHeaders, seedFixture } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson, IdAndSlugResponse } from './response-json.ts'
import { stringifyDraftWithoutBaseRevision } from './wiki-api-fixture.ts'
import {
  seedAdminWikiTrashFixture,
  uploadPurgeAttachment,
  expectPurgedWikiDependents,
} from './wiki-api-trash-fixture.ts'

const emptyLength = 0

const emailSuffixLength = 8
const expiredTrashAgeDays = 31
const expiredTrashAgeSeconds = expiredTrashAgeDays * SECONDS_PER_DAY
const expectedPurgeCount = 1

export const requirePurgeAdmin = async (): Promise<void> => {
  const { req, slug, workspaceId } = await seedAdminWikiTrashFixture()
  const uuid = await runTestEffect(fixtureUuid)
  const memberUser = await seedUser(`trash-member-${String.takeLeft(uuid, emailSuffixLength)}@example.com`)
  await seedMember(workspaceId, memberUser.id, 'member')
  const memberToken = await seedToken(workspaceId, memberUser.id)

  const res = await req('http://localhost/api/wiki/purge-trash', {
    headers: authHeaders(memberToken, slug),
    method: 'POST',
  })
  expect(res.status).toBe(HTTP_FORBIDDEN)
}

export const purgeExpiredDependents = async (): Promise<void> => {
  const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
  const oldPage = await createPage('Trash Purge Old', 'purge-old-searchterm')
  await createPage('Trash Purge Old Target', 'content')
  await req(
    `http://localhost/api/wiki/${oldPage.slug}`,
    requestOptionsWithBody(
      'PUT',
      authHeaders(token, slug),
      JSON.stringify({ content: 'see [[Trash Purge Old Target]]' }),
    ),
  )
  const { oldAttachmentId, oldR2Key } = await uploadPurgeAttachment(oldPage.id, { slug, token }, req)
  await req(
    `http://localhost/api/wiki/${oldPage.slug}/watch`,
    requestOptionsWithBody('POST', authHeaders(token, slug), JSON.stringify({})),
  )
  await req(
    `http://localhost/api/wiki/${oldPage.slug}/draft`,
    requestOptionsWithBody('PUT', authHeaders(token, slug), stringifyDraftWithoutBaseRevision(oldPage.slug, 'draft')),
  )
  await req(
    `http://localhost/api/wiki/${oldPage.slug}`,
    requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ slug: 'trash-purge-old-renamed' })),
  )

  const recentPage = await createPage('Trash Purge Recent', 'content')

  await trashPage('trash-purge-old-renamed')
  await trashPage(recentPage.slug)

  // Only the OLD page's trash timestamp is backdated past the retention window.
  await env.DB.prepare('UPDATE wiki_pages SET deleted_at = ? WHERE id = ?')
    .bind(currentEpochSeconds() - expiredTrashAgeSeconds, oldPage.id)
    .run()

  const purgeRes = await req('http://localhost/api/wiki/purge-trash', {
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(purgeRes.status).toBe(HTTP_OK)
  const purged = await readNativeJson(
    purgeRes,
    Schema.Struct({ purgedCount: Schema.Number, purgedIds: Schema.Array(Schema.String).pipe(Schema.mutable) }),
  )
  expect(purged.purgedCount).toBe(expectedPurgeCount)
  expect(purged.purgedIds).toStrictEqual([oldPage.id])

  await expectPurgedWikiDependents(oldPage.id, oldAttachmentId, oldR2Key)

  // The recently-trashed page (not yet 30 days old) survives the purge untouched.
  await expect(
    env.DB.prepare('SELECT id FROM wiki_pages WHERE id = ?').bind(recentPage.id).first(),
  ).resolves.not.toBeNull()
}

export const isolateWorkspacePurge = async (): Promise<void> => {
  const { req, slug, token } = await seedAdminWikiTrashFixture()
  const other = await seedFixture({ role: 'admin' })
  const createOtherRes = await req(
    'http://localhost/api/wiki',
    requestOptionsWithBody(
      'POST',
      authHeaders(other.token, other.workspace.slug),
      JSON.stringify({ content: 'content', title: 'Other Workspace Trash Page' }),
    ),
  )
  const otherPage = await readNativeJson(createOtherRes, IdAndSlugResponse)
  await req(`http://localhost/api/wiki/${otherPage.slug}`, {
    headers: authHeaders(other.token, other.workspace.slug),
    method: 'DELETE',
  })
  await env.DB.prepare('UPDATE wiki_pages SET deleted_at = ? WHERE id = ?')
    .bind(currentEpochSeconds() - expiredTrashAgeSeconds, otherPage.id)
    .run()

  const purgeRes = await req('http://localhost/api/wiki/purge-trash', {
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(purgeRes.status).toBe(HTTP_OK)
  const purged = await readNativeJson(
    purgeRes,
    Schema.Struct({ purgedIds: Schema.Array(Schema.String).pipe(Schema.mutable) }),
  )
  expect(purged.purgedIds).not.toContain(otherPage.id)
  await expect(
    env.DB.prepare('SELECT id FROM wiki_pages WHERE id = ?').bind(otherPage.id).first(),
  ).resolves.not.toBeNull()
}

export const reparentLiveChild = async (): Promise<void> => {
  const { prepareExpiredTrash, createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
  const grandparent = await createPage('Purge Reparent Grandparent', 'content')
  const parent = await createPage('Purge Reparent Parent', 'content', {
    parentId: grandparent.id,
  })
  const child = await createPage('Purge Reparent Child', 'content', { parentId: parent.id })

  /*
   * Cascade-trash grandparent -> parent -> child as one batch, then undelete just the
   * child on its own — it's now live again with parent_id still pointing at the
   * still-trashed `parent`.
   */
  await trashPage(grandparent.slug, true)
  const undeleteRes = await req(`http://localhost/api/wiki/trash/${child.id}/undelete`, {
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(undeleteRes.status).toBe(HTTP_OK)

  await prepareExpiredTrash().run()

  const purgeRes = await req('http://localhost/api/wiki/purge-trash', {
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(purgeRes.status).toBe(HTTP_OK)
  const purged = await readNativeJson(
    purgeRes,
    Schema.Struct({ purgedIds: Schema.Array(Schema.String).pipe(Schema.mutable) }),
  )
  expect(purged.purgedIds).toStrictEqual(expect.arrayContaining([grandparent.id, parent.id]))

  const childRow = await env.DB.prepare('SELECT parent_id FROM wiki_pages WHERE id = ?')
    .bind(child.id)
    .first<{ parent_id: string | null }>()
  /* The parent_id value must not dangle — it either got nulled or repointed at a surviving
   * ancestor, never left pointing at grandparent/parent (both now purged). */
  expect(Predicate.isNullish(childRow?.parent_id)).toBe(true)
}

export const purgePageRevisions = async (): Promise<void> => {
  const { prepareExpiredTrash, createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
  const page = await createPage('Purge Revisions Page', 'v1')
  await req(
    `http://localhost/api/wiki/${page.slug}`,
    requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v2' })),
  )
  const revisionsBefore = await env.DB.prepare('SELECT id FROM wiki_revisions WHERE page_id = ?')
    .bind(page.id)
    .all<{ id: string }>()
  expect(revisionsBefore.results).not.toHaveLength(emptyLength)

  await trashPage(page.slug)
  await prepareExpiredTrash().run()

  const purgeRes = await req('http://localhost/api/wiki/purge-trash', {
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(purgeRes.status).toBe(HTTP_OK)

  const revisionsAfter = await env.DB.prepare('SELECT id FROM wiki_revisions WHERE page_id = ?')
    .bind(page.id)
    .all<{ id: string }>()
  expect(revisionsAfter.results).toStrictEqual([])
}
