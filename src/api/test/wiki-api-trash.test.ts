import { Predicate, String, Schema } from 'effect'
import { expect, describe, test, assert } from 'vite-plus/test'

import { ApiResults } from '#contracts/api-results.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedUser, seedMember, seedToken, seedFixture } from './helpers.ts'
import type { JsonRpcError, JsonRpcResult } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { readNativeJson, IdAndSlugResponse, SlugListResponse, IdResponse, IdListResponse } from './response-json.ts'
import {
  stringifyDraftWithoutBaseRevision,
  seedWikiAdminWorkspaceFixture,
  resetRateLimitAndFetch,
  mcpCall,
  mcpData,
} from './wiki-api-fixture.ts'
import type { WikiWorkspaceFixture } from './wiki-api-fixture.ts'

const seedAdminWikiTrashFixture = async function seedAdminWikiTrashFixture(): Promise<
  WikiWorkspaceFixture & {
    prepareExpiredTrash: (seconds?: number) => D1PreparedStatement
    createPage: (
      title: string,
      content: string,
      opts?: Record<string, unknown>,
    ) => Promise<{ id: string; slug: string }>
    req: (url: string, opts?: RequestInit) => Promise<Response>
    trashPage: (pageSlug: string, cascade?: boolean) => Promise<void>
  }
> {
  const { token, slug, workspaceId } = await seedWikiAdminWorkspaceFixture()

  const createPage = async function createPage(
    title: string,
    content: string,
    opts?: Record<string, unknown>,
  ): Promise<{ id: string; slug: string }> {
    const res = await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody('POST', authHeaders(token, slug), JSON.stringify({ title, content, ...opts })),
    )
    expect(res.status).toBe(201)
    return readNativeJson(res, IdAndSlugResponse)
  }

  const trashPage = async function trashPage(pageSlug: string, cascade = false): Promise<void> {
    const res = await resetRateLimitAndFetch(`http://localhost/api/wiki/${pageSlug}${cascade ? '?cascade=true' : ''}`, {
      method: 'DELETE',
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(200)
  }

  const prepareExpiredTrash = function prepareExpiredTrash(seconds = 31 * 24 * 60 * 60): D1PreparedStatement {
    return env.DB.prepare(
      'UPDATE wiki_pages SET deleted_at = ? WHERE workspace_id = ? AND deleted_at IS NOT NULL',
    ).bind(currentEpochSeconds() - seconds, workspaceId)
  }

  return { prepareExpiredTrash, createPage, req: resetRateLimitAndFetch, slug, token, trashPage, workspaceId }
}

const uploadPurgeAttachment = async function uploadPurgeAttachment(
  pageId: string,
  { slug, token }: { slug: string; token: string },
  req: typeof resetRateLimitAndFetch,
): Promise<{ oldAttachmentId: string; oldR2Key: string | undefined }> {
  const oldForm = new FormData()
  oldForm.append('file', new File(['old'], 'old.txt', { type: 'text/plain' }))
  oldForm.append('entityType', 'wiki_page')
  oldForm.append('entityId', pageId)
  const oldUploadRes = await req(
    'http://localhost/api/files',
    requestOptionsWithBody('POST', { Authorization: `Bearer ${token}`, 'X-Workspace-Slug': slug }, oldForm),
  )
  const { id: oldAttachmentId } = await readNativeJson(oldUploadRes, IdResponse)
  const resolvedValue = await env.DB.prepare('SELECT r2_key FROM attachments WHERE id = ?')
    .bind(oldAttachmentId)
    .first<{ r2_key: string }>()
  return { oldAttachmentId, oldR2Key: resolvedValue?.r2_key }
}

const expectPurgedPageIndexes = async function expectPurgedPageIndexes(pageId: string): Promise<void> {
  await expect(
    env.DB.prepare('SELECT page_id FROM wiki_fts WHERE page_id = ?').bind(pageId).first(),
  ).resolves.toBeNull()
  await expect(
    env.DB.prepare('SELECT id FROM wiki_links WHERE source_page_id = ?').bind(pageId).first(),
  ).resolves.toBeNull()
  await expect(
    env.DB.prepare('SELECT page_id FROM wiki_watchers WHERE page_id = ?').bind(pageId).first(),
  ).resolves.toBeNull()
  await expect(
    env.DB.prepare('SELECT page_id FROM wiki_drafts WHERE page_id = ?').bind(pageId).first(),
  ).resolves.toBeNull()
  await expect(
    env.DB.prepare('SELECT id FROM wiki_redirects WHERE page_id = ?').bind(pageId).first(),
  ).resolves.toBeNull()
}

const expectPurgedWikiDependents = async function expectPurgedWikiDependents(
  pageId: string,
  attachmentId: string,
  r2Key: string | undefined,
): Promise<void> {
  await expect(env.DB.prepare('SELECT id FROM wiki_pages WHERE id = ?').bind(pageId).first()).resolves.toBeNull()
  await expect(env.DB.prepare('SELECT id FROM attachments WHERE id = ?').bind(attachmentId).first()).resolves.toBeNull()
  if (Predicate.isNotNullish(r2Key) && String.isNonEmpty(r2Key)) {
    await expect(env.R2.get(r2Key)).resolves.toBeNull()
  }
  await expectPurgedPageIndexes(pageId)
}

describe('wiki trash (PROJ-496)', () => {
  test('a trashed page disappears from the list, tree, search, stale-pages, and templates endpoints', async () => {
    const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
    const page = await createPage('Trash List Page', 'trash-list-searchterm')
    await trashPage(page.slug)

    const listRes = await req('http://localhost/api/wiki', { headers: authHeaders(token, slug) })
    const listed = await readNativeJson(listRes, ApiResults.apiListWikiPages)
    expect(listed.some((listedPage) => listedPage.id === page.id)).toBe(false)

    const treeRes = await req('http://localhost/api/wiki/tree', {
      headers: authHeaders(token, slug),
    })
    interface TreeNode {
      id: string
      children: TreeNode[]
    }
    const flatten = (nodes: Readonly<TreeNode[]>): string[] =>
      nodes.flatMap((node) => [node.id, ...flatten(node.children)])
    const tree = await readNativeJson(treeRes, ApiResults.apiGetWikiTree)
    expect(flatten(tree)).not.toContain(page.id)

    const searchRes = await req('http://localhost/api/wiki/search?q=trash-list-searchterm', {
      headers: authHeaders(token, slug),
    })
    await expect(searchRes.json()).resolves.toStrictEqual([])

    const templatePage = await createPage('Trash Template Page', ['---', 'template: true', '---', 'content'].join('\n'))
    await trashPage(templatePage.slug)
    const templatesRes = await req('http://localhost/api/wiki/templates', {
      headers: authHeaders(token, slug),
    })
    const templates = await readNativeJson(templatesRes, ApiResults.apiListWikiTemplates)
    expect(templates.some((template) => template.id === templatePage.id)).toBe(false)
  })

  test('handles GET /api/wiki/:slug and GET /api/wiki/:id both 404 for a trashed page', async () => {
    const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
    const page = await createPage('Trash Get Page', 'content')
    await trashPage(page.slug)

    const bySlug = await req(`http://localhost/api/wiki/${page.slug}`, {
      headers: authHeaders(token, slug),
    })
    expect(bySlug.status).toBe(404)

    const byId = await req(`http://localhost/api/wiki/${page.id}`, {
      headers: authHeaders(token, slug),
    })
    expect(byId.status).toBe(404)
  })

  test('a trashed source page no longer counts as a backlink', async () => {
    const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
    const target = await createPage('Trash Backlink Target', 'target content')
    const source = await createPage('Trash Backlink Source', 'see [[Trash Backlink Target]]')

    const liveSourceBacklinks = await req(`http://localhost/api/wiki/${target.slug}/backlinks`, {
      headers: authHeaders(token, slug),
    })
    await expect(readNativeJson(liveSourceBacklinks, SlugListResponse)).resolves.toStrictEqual([
      expect.objectContaining({ slug: source.slug, title: 'Trash Backlink Source' }),
    ])

    await trashPage(source.slug)
    const trashedSourceBacklinks = await req(`http://localhost/api/wiki/${target.slug}/backlinks`, {
      headers: authHeaders(token, slug),
    })
    await expect(trashedSourceBacklinks.json()).resolves.toStrictEqual([])
  })

  test('a redirect pointing at a trashed page 404s instead of resolving', async () => {
    const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
    const page = await createPage('Trash Redirect Target', 'content')
    const renameRes = await req(
      `http://localhost/api/wiki/${page.slug}`,
      requestOptionsWithBody(
        'PUT',
        authHeaders(token, slug),
        JSON.stringify({ slug: 'trash-redirect-target-renamed' }),
      ),
    )
    expect(renameRes.status).toBe(200)

    // The OLD slug is now just a redirect; it must still resolve to the live page...
    const stillLive = await req(`http://localhost/api/wiki/${page.slug}`, {
      headers: authHeaders(token, slug),
    })
    expect(stillLive.status).toBe(200)

    /*
     * ...but once the page (now at the new slug) is trashed, the redirect must 404
     * rather than resolving to a page that no longer exists in any live read path.
     */
    await trashPage('trash-redirect-target-renamed')
    const afterTrash = await req(`http://localhost/api/wiki/${page.slug}`, {
      headers: authHeaders(token, slug),
    })
    expect(afterTrash.status).toBe(404)
  })

  test('cascade trash moves the whole subtree as one unit: same deleted_at, all 404 via the API', async () => {
    expect.hasAssertions()
    const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
    const parent = await createPage('Trash Cascade Parent', 'content')
    const child = await createPage('Trash Cascade Child', 'content', { parentId: parent.id })
    const grandchild = await createPage('Trash Cascade Grandchild', 'content', {
      parentId: child.id,
    })

    await trashPage(parent.slug, true)

    const rows = await env.DB.prepare('SELECT id, deleted_at FROM wiki_pages WHERE id IN (?, ?, ?)')
      .bind(parent.id, child.id, grandchild.id)
      .all<{ id: string; deleted_at: number | null }>()
    expect(rows.results).toHaveLength(3)
    const deletedAts = new Set(rows.results.map((result) => result.deleted_at))
    expect(deletedAts.size).toBe(1)
    expect(rows.results.every((result) => Predicate.isNotNullish(result.deleted_at))).toBe(true)

    await runInOrder([parent, child, grandchild], async (page): Promise<void> => {
      const res = await req(`http://localhost/api/wiki/${page.slug}`, {
        headers: authHeaders(token, slug),
      })
      expect(res.status).toBe(404)
    })
  })

  test('handles GET /api/wiki/trash lists trashed pages with a purgeAfter timestamp, and excludes live pages', async () => {
    const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
    const live = await createPage('Trash List Live', 'content')
    const trashed = await createPage('Trash List Trashed', 'content')
    await trashPage(trashed.slug)

    const res = await req('http://localhost/api/wiki/trash', { headers: authHeaders(token, slug) })
    expect(res.status).toBe(200)
    const rows = await readNativeJson(
      res,
      Schema.Array(Schema.Struct({ deleted_at: Schema.Number, id: Schema.String, purgeAfter: Schema.Number })).pipe(
        Schema.mutable,
      ),
    )
    expect(rows.some((selectedRow) => selectedRow.id === live.id)).toBe(false)
    const row = rows.find((selectedRow) => selectedRow.id === trashed.id)
    assert.isDefined(row)
    expect(row.purgeAfter).toBe(row.deleted_at + 30 * 24 * 60 * 60)
  })

  test('handles POST /api/wiki/trash/:id/undelete restores a trashed page: it becomes visible again', async () => {
    const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
    const page = await createPage('Trash Undelete Page', 'content')
    await trashPage(page.slug)

    const undeleteRes = await req(`http://localhost/api/wiki/trash/${page.id}/undelete`, {
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(undeleteRes.status).toBe(200)
    await expect(undeleteRes.json()).resolves.toMatchObject({ ok: true, id: page.id, slug: page.slug })

    const getRes = await req(`http://localhost/api/wiki/${page.slug}`, {
      headers: authHeaders(token, slug),
    })
    expect(getRes.status).toBe(200)
  })

  test("undelete rejects a slug that's since been taken by a new live page (409 conflict)", async () => {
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
    expect(undeleteRes.status).toBe(409)
  })

  test("undelete 404s for an unknown id and 400s for a page that isn't actually trashed", async () => {
    const { createPage, req, slug, token } = await seedAdminWikiTrashFixture()
    const unknownRes = await req(`http://localhost/api/wiki/trash/${await runTestEffect(fixtureUuid)}/undelete`, {
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(unknownRes.status).toBe(404)

    const live = await createPage('Trash Not Trashed Page', 'content')
    const notTrashedRes = await req(`http://localhost/api/wiki/trash/${live.id}/undelete`, {
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(notTrashedRes.status).toBe(400)
  })

  test('handles POST /api/wiki/purge-trash requires an admin/owner', async () => {
    const { req, slug, workspaceId } = await seedAdminWikiTrashFixture()
    const uuid = await runTestEffect(fixtureUuid)
    const memberUser = await seedUser(`trash-member-${uuid.slice(0, 8)}@example.com`)
    await seedMember(workspaceId, memberUser.id, 'member')
    const memberToken = await seedToken(workspaceId, memberUser.id)

    const res = await req('http://localhost/api/wiki/purge-trash', {
      headers: authHeaders(memberToken, slug),
      method: 'POST',
    })
    expect(res.status).toBe(403)
  })

  test('purge removes only pages trashed >30 days ago, cleaning up every dependent table + R2', async () => {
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
      .bind(currentEpochSeconds() - 31 * 24 * 60 * 60, oldPage.id)
      .run()

    const purgeRes = await req('http://localhost/api/wiki/purge-trash', {
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(purgeRes.status).toBe(200)
    const purged = await readNativeJson(
      purgeRes,
      Schema.Struct({ purgedCount: Schema.Number, purgedIds: Schema.Array(Schema.String).pipe(Schema.mutable) }),
    )
    expect(purged.purgedCount).toBe(1)
    expect(purged.purgedIds).toStrictEqual([oldPage.id])

    await expectPurgedWikiDependents(oldPage.id, oldAttachmentId, oldR2Key)

    // The recently-trashed page (not yet 30 days old) survives the purge untouched.
    await expect(
      env.DB.prepare('SELECT id FROM wiki_pages WHERE id = ?').bind(recentPage.id).first(),
    ).resolves.not.toBeNull()
  })

  test('covers MCP list_wiki_trash / undelete_wiki_page / purge_wiki_trash mirror the REST behavior', async () => {
    const { prepareExpiredTrash, createPage, slug, token, trashPage, workspaceId } = await seedAdminWikiTrashFixture()
    const mcp = async function mcp<T>(name: string, args: unknown): Promise<JsonRpcError | JsonRpcResult<T>> {
      await resetRateLimits()
      return mcpCall<T>(workspaceId, { arguments: args, name }, authHeaders(token, slug))
    }
    const page = await createPage('MCP Trash Page', 'content')
    await trashPage(page.slug)

    const trashList = mcpData(
      await mcp('list_wiki_trash', {}),
      Schema.Array(Schema.Struct({ id: Schema.String, purgeAfter: Schema.Number })).pipe(Schema.mutable),
    )
    expect(trashList.some((trashedPage) => trashedPage.id === page.id)).toBe(true)

    const restored = mcpData(
      await mcp('undelete_wiki_page', { id: page.id }),
      Schema.Struct({ id: Schema.String, ok: Schema.Boolean }),
    )
    expect(restored).toMatchObject({ ok: true, id: page.id })

    await trashPage(page.slug)
    await prepareExpiredTrash().run()
    const purged = mcpData(
      await mcp('purge_wiki_trash', {}),
      Schema.Struct({ purgedCount: Schema.Number, purgedIds: Schema.Array(Schema.String).pipe(Schema.mutable) }),
    )
    expect(purged.purgedIds).toContain(page.id)
  })

  test('a link to a trashed-but-not-purged page is reported as broken (listBrokenWikiLinks)', async () => {
    const { createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
    const target = await createPage('Trash Broken Link Target', 'target content')
    const source = await createPage('Trash Broken Link Source', 'see [[Trash Broken Link Target]]')

    const brokenRes = await req('http://localhost/api/wiki/broken-links', {
      headers: authHeaders(token, slug),
    })
    const initialBrokenLinks = await readNativeJson(brokenRes, ApiResults.apiListBrokenWikiLinks)
    expect(initialBrokenLinks.some((brokenLink) => brokenLink.targetTitle === 'Trash Broken Link Target')).toBe(false)

    /*
     * The target is trashed but not yet purged — target_page_id is still set (purge
     * is what nulls it out), so without the EXISTS-deleted_at clause this link would
     * stay silently "resolved" until the 30-day purge finally clears it.
     */
    await trashPage(target.slug)

    const updatedBrokenRes = await req('http://localhost/api/wiki/broken-links', {
      headers: authHeaders(token, slug),
    })
    const updatedBrokenLinks = await readNativeJson(updatedBrokenRes, ApiResults.apiListBrokenWikiLinks)
    expect(updatedBrokenLinks).toContainEqual(
      expect.objectContaining({ targetTitle: 'Trash Broken Link Target', sourceSlug: source.slug }),
    )
  })

  test("purge only removes trash in the caller's own workspace", async () => {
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
      .bind(currentEpochSeconds() - 31 * 24 * 60 * 60, otherPage.id)
      .run()

    const purgeRes = await req('http://localhost/api/wiki/purge-trash', {
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(purgeRes.status).toBe(200)
    const purged = await readNativeJson(
      purgeRes,
      Schema.Struct({ purgedIds: Schema.Array(Schema.String).pipe(Schema.mutable) }),
    )
    expect(purged.purgedIds).not.toContain(otherPage.id)
    await expect(
      env.DB.prepare('SELECT id FROM wiki_pages WHERE id = ?').bind(otherPage.id).first(),
    ).resolves.not.toBeNull()
  })

  test('trash list/undelete/purge never reach across workspaces', async () => {
    const { req, slug, token } = await seedAdminWikiTrashFixture()
    const other = await seedFixture({ role: 'admin' })
    const createOtherRes = await req(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(other.token, other.workspace.slug),
        JSON.stringify({ content: 'content', title: 'Cross Workspace Trash Page' }),
      ),
    )
    const otherPage = await readNativeJson(createOtherRes, IdAndSlugResponse)
    await req(`http://localhost/api/wiki/${otherPage.slug}`, {
      headers: authHeaders(other.token, other.workspace.slug),
      method: 'DELETE',
    })

    const listRes = await req('http://localhost/api/wiki/trash', {
      headers: authHeaders(token, slug),
    })
    const listed = await readNativeJson(listRes, IdListResponse)
    expect(listed.some((resultPage) => resultPage.id === otherPage.id)).toBe(false)

    const undeleteRes = await req(`http://localhost/api/wiki/trash/${otherPage.id}/undelete`, {
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(undeleteRes.status).toBe(404)
  })

  test('undeleting a cascade-trashed root also restores descendants sharing the same batch', async () => {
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
    expect(undeleteRes.status).toBe(200)
    await expect(undeleteRes.json()).resolves.toMatchObject({ ok: true, restoredCount: 3 })

    await runInOrder([parent, child, grandchild], async (page): Promise<void> => {
      const row = await env.DB.prepare('SELECT deleted_at FROM wiki_pages WHERE id = ?')
        .bind(page.id)
        .first<{ deleted_at: number | null }>()
      expect(row?.deleted_at).toBeNull()

      const res = await req(`http://localhost/api/wiki/${page.slug}`, {
        headers: authHeaders(token, slug),
      })
      expect(res.status).toBe(200)
    })
  })

  test("undeleting a cascade-trashed root 409s (not a raw 500) when a descendant's slug was reclaimed", async () => {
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
    expect(undeleteRes.status).toBe(409)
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
  })

  test('undeleting a cascade-trashed root does NOT restore a descendant trashed separately, same window', async () => {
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
    expect(undeleteRes.status).toBe(200)
    await expect(undeleteRes.json()).resolves.toMatchObject({ ok: true, restoredCount: 1 })

    const childRow = await env.DB.prepare('SELECT deleted_at FROM wiki_pages WHERE id = ?')
      .bind(child.id)
      .first<{ deleted_at: number | null }>()
    expect(childRow?.deleted_at).not.toBeNull()
  })

  test("non-cascade trash leaves a trashed child's parent_id untouched; undelete restores original parent", async () => {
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
    expect(undeleteRes.status).toBe(200)

    const restoredRow = await env.DB.prepare('SELECT parent_id FROM wiki_pages WHERE id = ?')
      .bind(child.id)
      .first<{ parent_id: string | null }>()
    expect(restoredRow?.parent_id).toBe(parent.id)
  })

  test('purge re-parents a live child left pointing at a page that gets purged', async () => {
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
    expect(undeleteRes.status).toBe(200)

    await prepareExpiredTrash().run()

    const purgeRes = await req('http://localhost/api/wiki/purge-trash', {
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(purgeRes.status).toBe(200)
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
  })

  test('purge deletes wiki_revisions rows for purged pages', async () => {
    const { prepareExpiredTrash, createPage, req, slug, token, trashPage } = await seedAdminWikiTrashFixture()
    const page = await createPage('Purge Revisions Page', 'v1')
    await req(
      `http://localhost/api/wiki/${page.slug}`,
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v2' })),
    )
    const revisionsBefore = await env.DB.prepare('SELECT id FROM wiki_revisions WHERE page_id = ?')
      .bind(page.id)
      .all<{ id: string }>()
    expect(revisionsBefore.results.length).toBeGreaterThan(0)

    await trashPage(page.slug)
    await prepareExpiredTrash().run()

    const purgeRes = await req('http://localhost/api/wiki/purge-trash', {
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(purgeRes.status).toBe(200)

    const revisionsAfter = await env.DB.prepare('SELECT id FROM wiki_revisions WHERE page_id = ?')
      .bind(page.id)
      .all<{ id: string }>()
    expect(revisionsAfter.results).toHaveLength(0)
  })
})
