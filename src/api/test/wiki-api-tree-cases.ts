import { expect, assert } from '@effect/vitest'
import { Schema } from 'effect'

import { HTTP_BAD_REQUEST, HTTP_CREATED, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { readNativeJson, IdAndSlugResponse, IdResponse, SlugResponse } from './response-json.ts'
import { seedWikiApiFixture, seedPageChain, uploadFileToPage } from './wiki-fixture.ts'

const maximumDepth = 5
const reparentChainLength = 4
const expectedChildCount = 1

export const createChildPage = async (): Promise<void> => {
  const { slug, token } = await seedWikiApiFixture()
  const parentRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: 'parent content', title: 'Parent' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(parentRes.status).toBe(HTTP_CREATED)
  const parent = await readNativeJson(parentRes, IdAndSlugResponse)

  const childRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: 'child content', parentId: parent.id, title: 'Child' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(childRes.status).toBe(HTTP_CREATED)
  const child = await readNativeJson(childRes, IdAndSlugResponse)

  const getRes = await fetchNativeApi(`http://localhost/api/wiki/${child.slug}`, {
    headers: authHeaders(token, slug),
  })
  const page = await readNativeJson(getRes, Schema.Struct({ parent_id: Schema.String }))
  expect(page.parent_id).toBe(parent.id)
}

export const rejectDeepChild = async (): Promise<void> => {
  expect.hasAssertions()
  const { slug, token } = await seedWikiApiFixture()
  const parentId = await seedPageChain(authHeaders(token, slug), 'Level', maximumDepth)

  // Reset rate limit so the validation check (not the limiter) fires on the 6th request.
  await resetRateLimits()

  // Level 6 must be rejected (parent is at depth 5 → child would be depth 6)
  const res = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', parentId, title: 'Too deep' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(res.status).toBe(HTTP_BAD_REQUEST)
  const bodyShape = Schema.Struct({
    error: Schema.Struct({ formErrors: Schema.Array(Schema.String).pipe(Schema.mutable) }),
  })
  const body = await readNativeJson(res, bodyShape)
  expect(body.error.formErrors[0]).toMatch(/Maximum wiki nesting depth/u)
}

export const rejectDeepReparent = async (): Promise<void> => {
  // Build a 4-level chain: L0 -> L1 -> L2 -> L3 (L3 sits at depth 3).
  expect.hasAssertions()
  const { slug, token } = await seedWikiApiFixture()
  const l3Id = await seedPageChain(authHeaders(token, slug), 'Chain', reparentChainLength)

  await resetRateLimits()

  // Build a separate 3-level subtree: A -> A1 -> A2 (A has height 2).
  const aRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', title: 'Subtree Root A' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(aRes.status).toBe(HTTP_CREATED)
  const responseBody = await readNativeJson(aRes, IdAndSlugResponse)

  await resetRateLimits()
  const a1Res = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', parentId: responseBody.id, title: 'Subtree A1' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(a1Res.status).toBe(HTTP_CREATED)
  const a1 = await readNativeJson(a1Res, IdResponse)

  await resetRateLimits()
  const a2Res = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', parentId: a1.id, title: 'Subtree A2' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(a2Res.status).toBe(HTTP_CREATED)

  await resetRateLimits()

  /*
   * Moving A (height 2) under L3 (depth 3) would put A2 at depth 3+1+2 = 6, which
   * exceeds the max nesting depth of 5 (indices 0..4) even though A's OWN new depth
   * (4) is within range — the check must look at the whole subtree, not just A.
   */
  const moveRes = await fetchNativeApi(`http://localhost/api/wiki/${responseBody.slug}`, {
    body: JSON.stringify({ parent: { kind: 'page', parentId: l3Id } }),
    headers: authHeaders(token, slug),
    method: 'PUT',
  })
  expect(moveRes.status).toBe(HTTP_BAD_REQUEST)
  const moveBodyShape = Schema.Struct({
    error: Schema.Struct({ formErrors: Schema.Array(Schema.String).pipe(Schema.mutable) }),
  })
  const moveBody = await readNativeJson(moveRes, moveBodyShape)
  expect(moveBody.error.formErrors[0]).toMatch(/Maximum wiki nesting depth/u)
}

export const handleLegacyCycle = async (): Promise<void> => {
  const { slug, token } = await seedWikiApiFixture()
  /*
   * A cycle can't be created through the API (validateParentDepth's ancestor walk has
   * its own `seen`-set cycle guard), but a legacy row or a direct DB write could leave
   * one behind IN THE SUBTREE being moved. Seed X -> Y -> X directly via raw SQL (Y's
   * parent is X, then X's parent is reset to Y), then move X itself somewhere else:
   * getSubtreeHeight(db, X, ...) starts its recursive walk AT X and, joining into
   * children by parent_id, finds Y then loops back to X — without the depth bound this
   * never terminates.
   */
  const xRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', title: 'Cycle X' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(xRes.status).toBe(HTTP_CREATED)
  const responseBody = await readNativeJson(xRes, IdAndSlugResponse)

  await resetRateLimits()
  const yRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', parentId: responseBody.id, title: 'Cycle Y' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(yRes.status).toBe(HTTP_CREATED)
  const cycleChild = await readNativeJson(yRes, IdResponse)

  // Seed the cycle: X's parent is now Y (Y's parent is already X).
  await env.DB.prepare('UPDATE wiki_pages SET parent_id = ? WHERE id = ?').bind(cycleChild.id, responseBody.id).run()

  await resetRateLimits()
  const otherRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', title: 'Cycle New Parent' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  expect(otherRes.status).toBe(HTTP_CREATED)
  const other = await readNativeJson(otherRes, IdResponse)

  await resetRateLimits()
  /*
   * Moving X under `other` computes getSubtreeHeight(X), which walks into the X<->Y
   * cycle. This must resolve promptly (reject or succeed), never hang.
   */
  const moveRes = await fetchNativeApi(`http://localhost/api/wiki/${responseBody.slug}`, {
    body: JSON.stringify({ parent: { kind: 'page', parentId: other.id } }),
    headers: authHeaders(token, slug),
    method: 'PUT',
  })
  expect([HTTP_OK, HTTP_BAD_REQUEST]).toContain(moveRes.status)
}

export const readPageTree = async (): Promise<void> => {
  const { slug, token } = await seedWikiApiFixture()
  const rootRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', title: 'Root' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  const root = await readNativeJson(rootRes, IdResponse)

  const childRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', parentId: root.id, title: 'Child' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  const child = await readNativeJson(childRes, IdResponse)

  const treeRes = await fetchNativeApi('http://localhost/api/wiki/tree', {
    headers: authHeaders(token, slug),
  })
  expect(treeRes.status).toBe(HTTP_OK)
  const childShape = Schema.Struct({ children: Schema.Array(Schema.Unknown).pipe(Schema.mutable), id: Schema.String })
  const treeShape = Schema.Array(
    Schema.Struct({
      children: Schema.Array(childShape).pipe(Schema.mutable),
      id: Schema.String,
    }),
  ).pipe(Schema.mutable)
  const tree = await readNativeJson(treeRes, treeShape)
  const rootNode = tree.find((node) => node.id === root.id)
  assert.isDefined(rootNode)
  expect(rootNode.children).toHaveLength(expectedChildCount)
  expect(rootNode.children[0].id).toBe(child.id)
  expect(rootNode.children[0].children).toStrictEqual([])
}

export const reparentPage = async (): Promise<void> => {
  const { slug, token } = await seedWikiApiFixture()
  const aRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: 'a', title: 'Page A' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  const responseBody = await readNativeJson(aRes, IdAndSlugResponse)

  const bRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: 'b', title: 'Page B' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  const childPage = await readNativeJson(bRes, SlugResponse)

  // Reparent B under A
  const updateRes = await fetchNativeApi(`http://localhost/api/wiki/${childPage.slug}`, {
    body: JSON.stringify({ parent: { kind: 'page', parentId: responseBody.id } }),
    headers: authHeaders(token, slug),
    method: 'PUT',
  })
  expect(updateRes.status).toBe(HTTP_OK)

  const getRes = await fetchNativeApi(`http://localhost/api/wiki/${childPage.slug}`, {
    headers: authHeaders(token, slug),
  })
  const page = await readNativeJson(getRes, Schema.Struct({ parent_id: Schema.String }))
  expect(page.parent_id).toBe(responseBody.id)
}

export const promoteChildren = async (): Promise<void> => {
  await seedWikiApiFixture()
  const owner = await seedFixture({ role: 'owner' })
  const ownerHeaders = authHeaders(owner.token, owner.workspace.slug)

  const grandparentRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', title: 'Grandparent' }),
    headers: ownerHeaders,
    method: 'POST',
  })
  const grandparent = await readNativeJson(grandparentRes, IdResponse)

  const parentRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', parentId: grandparent.id, title: 'Parent To Delete' }),
    headers: ownerHeaders,
    method: 'POST',
  })
  const parent = await readNativeJson(parentRes, IdAndSlugResponse)

  const childRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', parentId: parent.id, title: 'Child' }),
    headers: ownerHeaders,
    method: 'POST',
  })
  const child = await readNativeJson(childRes, IdAndSlugResponse)

  const delRes = await fetchNativeApi(`http://localhost/api/wiki/${parent.slug}`, {
    headers: ownerHeaders,
    method: 'DELETE',
  })
  expect(delRes.status).toBe(HTTP_OK)
  await expect(delRes.json()).resolves.toStrictEqual({ deletedCount: 1, linkedByCount: 0, ok: true })

  const childPageRes = await fetchNativeApi(`http://localhost/api/wiki/${child.slug}`, {
    headers: ownerHeaders,
  })
  const childPage = await readNativeJson(childPageRes, Schema.Struct({ parent_id: Schema.String }))
  expect(childPage.parent_id).toBe(grandparent.id)
}

export const deleteSubtree = async (): Promise<void> => {
  expect.hasAssertions()
  await seedWikiApiFixture()
  const owner = await seedFixture({ role: 'owner' })
  const ownerHeaders = authHeaders(owner.token, owner.workspace.slug)

  const parentRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', title: 'Cascade Parent' }),
    headers: ownerHeaders,
    method: 'POST',
  })
  const parent = await readNativeJson(parentRes, IdAndSlugResponse)

  const childRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', parentId: parent.id, title: 'Cascade Child' }),
    headers: ownerHeaders,
    method: 'POST',
  })
  const child = await readNativeJson(childRes, IdAndSlugResponse)

  const grandchildRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', parentId: child.id, title: 'Cascade Grandchild' }),
    headers: ownerHeaders,
    method: 'POST',
  })
  const grandchild = await readNativeJson(grandchildRes, SlugResponse)

  const delRes = await fetchNativeApi(`http://localhost/api/wiki/${parent.slug}?cascade=true`, {
    headers: ownerHeaders,
    method: 'DELETE',
  })
  expect(delRes.status).toBe(HTTP_OK)
  await expect(delRes.json()).resolves.toStrictEqual({ deletedCount: 3, linkedByCount: 0, ok: true })

  await resetRateLimits()
  await runInOrder([parent.slug, child.slug, grandchild.slug], async (pageSlug): Promise<void> => {
    const res = await fetchNativeApi(`http://localhost/api/wiki/${pageSlug}`, {
      headers: ownerHeaders,
    })
    expect(res.status).toBe(HTTP_NOT_FOUND)
  })
}

export const retainPageAttachment = async (): Promise<void> => {
  await seedWikiApiFixture()
  const owner = await seedFixture({ role: 'owner' })
  const ownerHeaders = authHeaders(owner.token, owner.workspace.slug)

  const pageRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', title: 'Page With File' }),
    headers: ownerHeaders,
    method: 'POST',
  })
  const page = await readNativeJson(pageRes, IdAndSlugResponse)

  const { attachmentId, r2Key } = await uploadFileToPage(owner.token, owner.workspace.slug, page.id)
  await expect(env.R2.get(r2Key)).resolves.not.toBeNull()

  const delRes = await fetchNativeApi(`http://localhost/api/wiki/${page.slug}`, {
    headers: ownerHeaders,
    method: 'DELETE',
  })
  expect(delRes.status).toBe(HTTP_OK)

  /*
   * PROJ-496: R2 cleanup moved to purge time — a soft-deleted page's attachment
   * object/row must still exist (e.g. so undelete leaves the page fully intact).
   */
  await expect(env.R2.get(r2Key)).resolves.not.toBeNull()
  const row = await env.DB.prepare('SELECT id FROM attachments WHERE id = ?').bind(attachmentId).first()
  expect(row).not.toBeNull()
}

export const retainSubtreeAttachments = async (): Promise<void> => {
  await seedWikiApiFixture()
  const owner = await seedFixture({ role: 'owner' })
  const ownerHeaders = authHeaders(owner.token, owner.workspace.slug)

  const parentRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', title: 'Cascade Parent With File' }),
    headers: ownerHeaders,
    method: 'POST',
  })
  const parent = await readNativeJson(parentRes, IdAndSlugResponse)

  const childRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: '', parentId: parent.id, title: 'Cascade Child With File' }),
    headers: ownerHeaders,
    method: 'POST',
  })
  const child = await readNativeJson(childRes, IdAndSlugResponse)

  const parentFile = await uploadFileToPage(owner.token, owner.workspace.slug, parent.id)
  const childFile = await uploadFileToPage(owner.token, owner.workspace.slug, child.id)
  await expect(env.R2.get(parentFile.r2Key)).resolves.not.toBeNull()
  await expect(env.R2.get(childFile.r2Key)).resolves.not.toBeNull()

  const delRes = await fetchNativeApi(`http://localhost/api/wiki/${parent.slug}?cascade=true`, {
    headers: ownerHeaders,
    method: 'DELETE',
  })
  expect(delRes.status).toBe(HTTP_OK)

  await expect(env.R2.get(parentFile.r2Key)).resolves.not.toBeNull()
  await expect(env.R2.get(childFile.r2Key)).resolves.not.toBeNull()
}
