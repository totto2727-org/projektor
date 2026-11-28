import { Schema, Predicate } from 'effect'
import { expect, assert } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_CONFLICT, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders } from './helpers.ts'
import { readNativeJson } from './response-json.ts'
import { seedAdminWikiTrashFixture } from './wiki-api-trash-fixture.ts'

export const restorePage = async (): Promise<void> => {
  const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
  const page = await createPage('Trash Undelete Page', 'content')
  await trashPage(page.slug)

  const undeleteRes = await req(`http://localhost/api/wiki/trash/${page.id}/undelete`, {
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(undeleteRes.status).toBe(HTTP_OK)
  await expect(undeleteRes.json()).resolves.toMatchObject({ ok: true, id: page.id, slug: page.slug })

  const getRes = await req(`http://localhost/api/wiki/${page.slug}`, {
    headers: authHeaders(token, slug),
  })
  expect(getRes.status).toBe(HTTP_OK)
}

export const rejectOccupiedSlug = async (): Promise<void> => {
  const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
  const page = await createPage('Trash Conflict Page', 'content')
  await trashPage(page.slug)

  // A brand-new page can now legitimately claim the freed-up slug.
  const reclaimed = await createPage('Trash Conflict Reclaimed', 'content', {
    slug: page.slug,
  })
  expect(reclaimed.slug).toBe(page.slug)

  const undeleteRes = await req(`http://localhost/api/wiki/trash/${page.id}/undelete`, {
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(undeleteRes.status).toBe(HTTP_CONFLICT)
}

export const validateRestoreTarget = async (): Promise<void> => {
  const { createPage, req, slug, token } = await seedAdminWikiTrashFixture()
  const unknownRes = await req(`http://localhost/api/wiki/trash/${await runTestEffect(fixtureUuid)}/undelete`, {
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(unknownRes.status).toBe(HTTP_NOT_FOUND)

  const live = await createPage('Trash Not Trashed Page', 'content')
  const notTrashedRes = await req(`http://localhost/api/wiki/trash/${live.id}/undelete`, {
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(notTrashedRes.status).toBe(HTTP_BAD_REQUEST)
}

export const restoreBatchDescendants = async (): Promise<void> => {
  expect.hasAssertions()
  const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
  const parent = await createPage('Cascade Undelete Parent', 'content')
  const child = await createPage('Cascade Undelete Child', 'content', { parentId: parent.id })
  const grandchild = await createPage('Cascade Undelete Grandchild', 'content', {
    parentId: child.id,
  })

  await trashPage(parent.slug, true)

  const undeleteRes = await req(`http://localhost/api/wiki/trash/${parent.id}/undelete`, {
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(undeleteRes.status).toBe(HTTP_OK)
  await expect(undeleteRes.json()).resolves.toMatchObject({ ok: true, restoredCount: 3 })

  await runInOrder([parent, child, grandchild], async (page): Promise<void> => {
    const row = await env.DB.prepare('SELECT deleted_at FROM wiki_pages WHERE id = ?')
      .bind(page.id)
      .first<{ deleted_at: number | null }>()
    expect(row?.deleted_at).toBeNull()

    const res = await req(`http://localhost/api/wiki/${page.slug}`, {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(HTTP_OK)
  })
}

export const rejectReclaimedDescendant = async (): Promise<void> => {
  const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
  const parent = await createPage('Cascade Undelete Conflict Parent', 'content')
  const child = await createPage('Cascade Undelete Conflict Child', 'content', {
    parentId: parent.id,
  })

  await trashPage(parent.slug, true)

  // A brand-new page claims the now-freed child slug while the subtree is trashed.
  const reclaimed = await createPage('Cascade Undelete Conflict Reclaimed', 'content', {
    slug: child.slug,
  })
  expect(reclaimed.slug).toBe(child.slug)

  const undeleteRes = await req(`http://localhost/api/wiki/trash/${parent.id}/undelete`, {
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(undeleteRes.status).toBe(HTTP_CONFLICT)
  const body = await readNativeJson(
    undeleteRes,
    Schema.Struct({ error: Schema.optional(Schema.String), message: Schema.optional(Schema.String) }),
  )
  const message = [body.error, body.message].find((value) => Predicate.isString(value))
  assert.isDefined(message)
  expect(message).toContain(child.slug)

  /*
   * Nothing in the batch should have been restored — the whole check runs before
   * any row is updated.
   */
  const parentRow = await env.DB.prepare('SELECT deleted_at FROM wiki_pages WHERE id = ?')
    .bind(parent.id)
    .first<{ deleted_at: number | null }>()
  expect(parentRow?.deleted_at).not.toBeNull()
}

export const preserveIndependentTrash = async (): Promise<void> => {
  const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
  /*
   * Regression test for the trash_batch_id disambiguation (PROJ-496 follow-up):
   * trashing the child alone and then cascade-trashing the parent right after, with
   * no artificial time offset, used to be indistinguishable from "trashed in one
   * cascade batch" when both landed on the same deleted_at second. trash_batch_id
   * gives each deleteWikiPage call its own identity regardless of timestamp, so this
   * now correctly leaves the independently-trashed child alone.
   */
  const parent = await createPage('Cascade Undelete Mixed Parent', 'content')
  const child = await createPage('Cascade Undelete Mixed Child', 'content', {
    parentId: parent.id,
  })
  await trashPage(child.slug)
  await trashPage(parent.slug, true)

  const undeleteRes = await req(`http://localhost/api/wiki/trash/${parent.id}/undelete`, {
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(undeleteRes.status).toBe(HTTP_OK)
  await expect(undeleteRes.json()).resolves.toMatchObject({ ok: true, restoredCount: 1 })

  const childRow = await env.DB.prepare('SELECT deleted_at FROM wiki_pages WHERE id = ?')
    .bind(child.id)
    .first<{ deleted_at: number | null }>()
  expect(childRow?.deleted_at).not.toBeNull()
}

export const preserveTrashedChildParent = async (): Promise<void> => {
  const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
  const parent = await createPage('Noncascade Reparent Parent', 'content')
  const child = await createPage('Noncascade Reparent Child', 'content', {
    parentId: parent.id,
  })
  await trashPage(child.slug)

  await trashPage(parent.slug, false)

  const childRow = await env.DB.prepare('SELECT parent_id FROM wiki_pages WHERE id = ?')
    .bind(child.id)
    .first<{ parent_id: string | null }>()
  expect(childRow?.parent_id).toBe(parent.id)

  const undeleteRes = await req(`http://localhost/api/wiki/trash/${child.id}/undelete`, {
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(undeleteRes.status).toBe(HTTP_OK)

  const restoredRow = await env.DB.prepare('SELECT parent_id FROM wiki_pages WHERE id = ?')
    .bind(child.id)
    .first<{ parent_id: string | null }>()
  expect(restoredRow?.parent_id).toBe(parent.id)
}
