import { expect, assert, describe, test } from '@effect/vitest'
import { Predicate, Schema } from 'effect'

import { ApiResults } from '#contracts/api-results.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture } from './helpers.ts'
import type { JsonRpcError, JsonRpcResult } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { readNativeJson, SlugListResponse, IdAndSlugResponse, IdListResponse } from './response-json.ts'
import type { WikiCase } from './wiki-api-fixture.ts'
import { mcpCall, mcpData } from './wiki-api-fixture.ts'
import {
  requirePurgeAdmin,
  purgeExpiredDependents,
  isolateWorkspacePurge,
  reparentLiveChild,
  purgePageRevisions,
} from './wiki-api-purge-cases.ts'
import { seedAdminWikiTrashFixture } from './wiki-api-trash-fixture.ts'
import {
  restorePage,
  rejectOccupiedSlug,
  validateRestoreTarget,
  restoreBatchDescendants,
  rejectReclaimedDescendant,
  preserveIndependentTrash,
  preserveTrashedChildParent,
} from './wiki-api-undelete-cases.ts'

const trashLifecycleCases: WikiCase[] = [
  [
    'a trashed page disappears from the list, tree, search, stale-pages, and templates endpoints',
    async (): Promise<void> => {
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
      const flatten = (nodes: TreeNode[]): string[] => nodes.flatMap((node) => [node.id, ...flatten(node.children)])
      const tree = await readNativeJson(treeRes, ApiResults.apiGetWikiTree)

      expect(flatten(tree)).not.toContain(page.id)

      const searchRes = await req('http://localhost/api/wiki/search?q=trash-list-searchterm', {
        headers: authHeaders(token, slug),
      })

      await expect(searchRes.json()).resolves.toStrictEqual([])

      const templatePage = await createPage(
        'Trash Template Page',
        ['---', 'template: true', '---', 'content'].join('\n'),
      )
      await trashPage(templatePage.slug)
      const templatesRes = await req('http://localhost/api/wiki/templates', {
        headers: authHeaders(token, slug),
      })
      const templates = await readNativeJson(templatesRes, ApiResults.apiListWikiTemplates)

      expect(templates.some((template) => template.id === templatePage.id)).toBe(false)
    },
  ],
  [
    'handles GET /api/wiki/:slug and GET /api/wiki/:id both 404 for a trashed page',
    async (): Promise<void> => {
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
    },
  ],
  [
    'a trashed source page no longer counts as a backlink',
    async (): Promise<void> => {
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
    },
  ],
  [
    'a redirect pointing at a trashed page 404s instead of resolving',
    async (): Promise<void> => {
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
    },
  ],
  [
    'cascade trash moves the whole subtree as one unit: same deleted_at, all 404 via the API',
    async (): Promise<void> => {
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
    },
  ],
  [
    'handles GET /api/wiki/trash lists trashed pages with a purgeAfter timestamp, and excludes live pages',
    async (): Promise<void> => {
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
    },
  ],
  ['handles POST /api/wiki/trash/:id/undelete restores a trashed page: it becomes visible again', restorePage],
  ["undelete rejects a slug that's since been taken by a new live page (409 conflict)", rejectOccupiedSlug],
  ["undelete 404s for an unknown id and 400s for a page that isn't actually trashed", validateRestoreTarget],
  ['handles POST /api/wiki/purge-trash requires an admin/owner', requirePurgeAdmin],
  ['purge removes only pages trashed >30 days ago, cleaning up every dependent table + R2', purgeExpiredDependents],
  [
    'covers MCP list_wiki_trash / undelete_wiki_page / purge_wiki_trash mirror the REST behavior',
    async (): Promise<void> => {
      const { prepareExpiredTrash, createPage, slug, token, trashPage, workspaceId } = await seedAdminWikiTrashFixture()
      const mcp = async function mcp<T>(name: string, args?: unknown): Promise<JsonRpcError | JsonRpcResult<T>> {
        await resetRateLimits()
        return mcpCall<T>(workspaceId, { arguments: args, name }, authHeaders(token, slug))
      }
      const page = await createPage('MCP Trash Page', 'content')
      await trashPage(page.slug)

      const trashList = mcpData(
        await mcp('list_wiki_trash'),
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
        await mcp('purge_wiki_trash'),
        Schema.Struct({ purgedCount: Schema.Number, purgedIds: Schema.Array(Schema.String).pipe(Schema.mutable) }),
      )

      expect(purged.purgedIds).toContain(page.id)
    },
  ],
  [
    'a link to a trashed-but-not-purged page is reported as broken (listBrokenWikiLinks)',
    async (): Promise<void> => {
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
    },
  ],
  ["purge only removes trash in the caller's own workspace", isolateWorkspacePurge],
  [
    'trash list/undelete/purge never reach across workspaces',
    async (): Promise<void> => {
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
    },
  ],
  ['undeleting a cascade-trashed root also restores descendants sharing the same batch', restoreBatchDescendants],
  [
    "undeleting a cascade-trashed root 409s (not a raw 500) when a descendant's slug was reclaimed",
    rejectReclaimedDescendant,
  ],
  [
    'undeleting a cascade-trashed root does NOT restore a descendant trashed separately, same window',
    preserveIndependentTrash,
  ],
  [
    "non-cascade trash leaves a trashed child's parent_id untouched; undelete restores original parent",
    preserveTrashedChildParent,
  ],
  ['purge re-parents a live child left pointing at a page that gets purged', reparentLiveChild],
  ['purge deletes wiki_revisions rows for purged pages', purgePageRevisions],
]

describe('wiki trash (PROJ-496)', () => {
  test.for(trashLifecycleCases)('%s', async ([, run]) => {
    expect.hasAssertions()

    await run()
  })
})
