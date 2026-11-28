import { Schema, Iterable, String } from 'effect'
import { assert, describe, test, expect } from 'vite-plus/test'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect, runIndexedInOrder, runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedFixture, authHeaders, seedProject, seedGroupGrant, seedWorkspaceRoles } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import {
  readNativeJson,
  IdResponse,
  IdAndSlugResponse,
  JsonListResponse,
  TitleListResponse,
  SlugResponse,
  IdListResponse,
} from './response-json.ts'
import type { WikiWorkspaceFixture } from './wiki-api-fixture.ts'

type WikiPageRowFixtureInput = Readonly<{
  pageSlug: string
  pageWorkspaceId: string
  projectId: string | null
  title: string
}>

const seedWikiApiFixture = async function seedWikiApiFixture(): Promise<
  WikiWorkspaceFixture & {
    seedWikiPageRow: (row: WikiPageRowFixtureInput) => Promise<void>
    userId: string
  }
> {
  const { token, workspace, user } = await seedFixture()
  const userId = user.id

  const seedWikiPageRow = async function seedWikiPageRow({
    pageWorkspaceId,
    projectId,
    pageSlug,
    title,
  }: WikiPageRowFixtureInput): Promise<void> {
    await env.DB.prepare(
      "INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content, created_by_id, updated_by_id, created_at, updated_at, tags, owners, is_template) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', 0)",
    )
      .bind(pageSlug, pageWorkspaceId, projectId, pageSlug, title, 'body', userId, userId, 1000, 1000)
      .run()
  }

  return { seedWikiPageRow, slug: workspace.slug, token, userId, workspaceId: workspace.id }
}

const uploadFileToPage = async function uploadFileToPage(
  uploadToken: string,
  uploadWorkspaceSlug: string,
  pageId: string,
): Promise<{ attachmentId: string; r2Key: string }> {
  const form = new FormData()
  form.append('file', new File(['attachment content'], 'doc.txt', { type: 'text/plain' }))
  form.append('entityType', 'wiki_page')
  form.append('entityId', pageId)
  const res = await fetchNativeApi('http://localhost/api/files', {
    body: form,
    headers: { Authorization: `Bearer ${uploadToken}`, 'X-Workspace-Slug': uploadWorkspaceSlug },
    method: 'POST',
  })
  const { id } = await readNativeJson(res, IdResponse)
  const row = await env.DB.prepare('SELECT r2_key FROM attachments WHERE id = ?').bind(id).first<{ r2_key: string }>()
  assert.exists(row)
  return { attachmentId: id, r2Key: row.r2_key }
}

const seedPageChain = async function seedPageChain(
  headers: Record<string, string>,
  prefix: string,
  depth: number,
): Promise<string> {
  const ids: string[] = []
  await runIndexedInOrder(depth, async (index): Promise<void> => {
    const parentId = ids.at(-1)
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        title: `${prefix} ${index}`,
        content: '',
        parentId: String.isEmpty(parentId ?? '') ? undefined : parentId,
      }),
      headers,
      method: 'POST',
    })
    expect(res.status).toBe(201)
    const created = await readNativeJson(res, IdResponse)
    ids.push(created.id)
  })
  const last = ids.at(-1)
  assert.exists(last)
  return last
}

describe('wiki API', () => {
  test('handles GET /api/wiki returns empty list initially', async () => {
    const { slug, token } = await seedWikiApiFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toStrictEqual([])
  })

  test('handles POST /api/wiki creates a page', async () => {
    const { slug, token } = await seedWikiApiFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: '# Welcome', title: 'Getting Started' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(201)
    const body = await readNativeJson(res, IdAndSlugResponse)
    expect(body.slug).toBe('getting-started')
  })

  describe('canonical page url (PROJ-307)', () => {
    test('create/get/update/list/tree all expose a resolvable url', async () => {
      const { slug, token } = await seedWikiApiFixture()
      const createRes = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'index', title: 'Weekly Updates' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      const created = await readNativeJson(createRes, Schema.Struct({ url: Schema.String }))
      expect(created.url).toBe('/wiki/weekly-updates')

      const getRes = await fetchNativeApi('http://localhost/api/wiki/weekly-updates', {
        headers: authHeaders(token, slug),
      })
      const fetched = await readNativeJson(getRes, Schema.Struct({ url: Schema.String }))
      expect(fetched.url).toBe('/wiki/weekly-updates')

      const updateRes = await fetchNativeApi('http://localhost/api/wiki/weekly-updates', {
        body: JSON.stringify({ content: 'index v2' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })
      const updated = await readNativeJson(updateRes, Schema.Struct({ url: Schema.String }))
      expect(updated.url).toBe('/wiki/weekly-updates')

      const listRes = await fetchNativeApi('http://localhost/api/wiki', {
        headers: authHeaders(token, slug),
      })
      const list = await readNativeJson(
        listRes,
        Schema.Array(Schema.Struct({ slug: Schema.String, url: Schema.String })).pipe(Schema.mutable),
      )
      expect(list.find((page) => page.slug === 'weekly-updates')?.url).toBe('/wiki/weekly-updates')

      const treeRes = await fetchNativeApi('http://localhost/api/wiki/tree', {
        headers: authHeaders(token, slug),
      })
      const tree = await readNativeJson(
        treeRes,
        Schema.Array(Schema.Struct({ slug: Schema.String, url: Schema.String })).pipe(Schema.mutable),
      )
      expect(tree.find((page) => page.slug === 'weekly-updates')?.url).toBe('/wiki/weekly-updates')
    })

    test('omits projectId from the url for a project-scoped page (slugs are workspace-unique, PROJ-483)', async () => {
      const { slug, token, userId, workspaceId } = await seedWikiApiFixture()
      const project = await seedProject(workspaceId)
      await seedGroupGrant(workspaceId, userId, project.id)
      const createRes = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'notes', projectId: project.id, title: 'Project Notes' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      const created = await readNativeJson(createRes, Schema.Struct({ url: Schema.String }))
      expect(created.url).toBe('/wiki/project-notes')
    })
  })

  test("covers PROJ-389: another workspace's owner cannot create a wiki page in this project", async () => {
    const { workspaceId } = await seedWikiApiFixture()
    const project = await seedProject(workspaceId)
    const otherOwner = await seedFixture({ role: 'owner' })
    const res = await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(otherOwner.token, otherOwner.workspace.slug),
        JSON.stringify({ content: 'x', projectId: project.id, title: 'Cross ws page' }),
      ),
    )
    expect(res.status).toBe(404)
  })

  test('handles GET /api/wiki/:slug retrieves a page by slug', async () => {
    const { slug, token } = await seedWikiApiFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: '## System design', title: 'Architecture' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi('http://localhost/api/wiki/architecture', {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(200)
    const page = await readNativeJson(res, Schema.Struct({ content: Schema.String, title: Schema.String }))
    expect(page.title).toBe('Architecture')
    expect(page.content).toBe('## System design')
  })

  test('handles GET /api/wiki/:slug returns 404 for unknown slug', async () => {
    const { slug, token } = await seedWikiApiFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki/does-not-exist', {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(404)
  })

  test('handles PUT /api/wiki/:slug updates content and saves a revision', async () => {
    const { slug, token } = await seedWikiApiFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'v1 content', title: 'Versioned' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const updateRes = await fetchNativeApi('http://localhost/api/wiki/versioned', {
      body: JSON.stringify({ content: 'v2 content', title: 'Versioned' }),
      headers: authHeaders(token, slug),
      method: 'PUT',
    })
    expect(updateRes.status).toBe(200)

    const pageRes = await fetchNativeApi('http://localhost/api/wiki/versioned', {
      headers: authHeaders(token, slug),
    })
    const page = await readNativeJson(pageRes, Schema.Struct({ content: Schema.String }))
    expect(page.content).toBe('v2 content')

    const revRes = await fetchNativeApi('http://localhost/api/wiki/versioned/revisions', {
      headers: authHeaders(token, slug),
    })
    const revisions = await readNativeJson(revRes, JsonListResponse)
    expect(revisions).toHaveLength(1)
  })

  test('handles GET /api/wiki/search finds pages by keyword', async () => {
    const { slug, token } = await seedWikiApiFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'Use wrangler to deploy', title: 'Deployment Guide' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'Welcome to the team', title: 'Onboarding' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi('http://localhost/api/wiki/search?q=wrangler', {
      headers: authHeaders(token, slug),
    })
    const results = await readNativeJson(res, TitleListResponse)
    expect(results).toHaveLength(1)
    expect(results[0].title).toBe('Deployment Guide')
  })

  /*
   * PROJ-489 (R7): a page with no verify_interval/status frontmatter signal at all gets
   * `freshness: null` — never fabricated. (R7 landed; full freshness behavior is
   * exercised in the "Wiki freshness model (PROJ-489)" describe block below.)
   */
  test('handles GET /api/wiki/search returns freshness: null for a page with no verification signal', async () => {
    expect.hasAssertions()
    const { slug, token } = await seedWikiApiFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'wrangler', title: 'Freshness Placeholder Page' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const res = await fetchNativeApi('http://localhost/api/wiki/search?q=wrangler', {
      headers: authHeaders(token, slug),
    })
    const results = await readNativeJson(
      res,
      Schema.Array(Schema.Struct({ freshness: Schema.Unknown })).pipe(Schema.mutable),
    )
    expect(results.length).toBeGreaterThan(0)
    Iterable.forEach(results, (result) => {
      expect(result.freshness).toBeNull()
    })
  })

  /*
   * PROJ-513: `type` is freeform (per the PRD) — an arbitrary value like "guide" is a
   * valid filter, just one that (correctly) matches nothing here. `status` stays a
   * closed enum, so an unrecognized value there is still rejected.
   */
  test('handles GET /api/wiki/search accepts an arbitrary type filter but rejects an unknown status (PROJ-513)', async () => {
    const { slug, token } = await seedWikiApiFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'wrangler', title: 'Noop Filter Page' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const okRes = await fetchNativeApi('http://localhost/api/wiki/search?q=wrangler&type=guide', {
      headers: authHeaders(token, slug),
    })
    expect(okRes.status).toBe(200)
    const badStatusRes = await fetchNativeApi('http://localhost/api/wiki/search?q=wrangler&status=fresh', {
      headers: authHeaders(token, slug),
    })
    expect(badStatusRes.status).toBe(400)
  })

  test('accepts a custom slug', async () => {
    const { slug, token } = await seedWikiApiFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'Root page', slug: 'home', title: 'Home' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const body = await readNativeJson(res, SlugResponse)
    expect(body.slug).toBe('home')
  })

  // --- canonical behavior parity tests ---

  test('handles GET /api/wiki?parentId= filters to children of that page (PROJ-244)', async () => {
    const { slug, token } = await seedWikiApiFixture()
    const parentRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'root', title: 'Parent Page' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const parent = await readNativeJson(parentRes, IdResponse)

    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'child', parentId: parent.id, title: 'Child Page' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'sibling', title: 'Unrelated Page' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi(`http://localhost/api/wiki?parentId=${parent.id}`, {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(200)
    const pages = await readNativeJson(res, TitleListResponse)
    expect(pages).toHaveLength(1)
    expect(pages[0].title).toBe('Child Page')
  })

  test('handles GET /api/wiki returns ALL pages regardless of parent hierarchy', async () => {
    const { slug, token } = await seedWikiApiFixture()
    const parentRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'root', title: 'Parent Page' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const parent = await readNativeJson(parentRes, IdAndSlugResponse)

    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'child', parentId: parent.id, title: 'Child Page' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi('http://localhost/api/wiki', {
      headers: authHeaders(token, slug),
    })
    const pages = await readNativeJson(res, JsonListResponse)
    expect(pages).toHaveLength(2)
  })

  test('handles GET /api/wiki/search with no query returns empty array', async () => {
    const { slug, token } = await seedWikiApiFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'content', title: 'Some Page' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const res = await fetchNativeApi('http://localhost/api/wiki/search', {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toStrictEqual([])
  })

  /*
   * PROJ-486: replaces the old "first 250 chars" excerpt with an FTS5 snippet()
   * that is anchored to the actual match and highlighted with ** markers.
   */
  test('handles GET /api/wiki/search snippet is match-anchored and highlighted', async () => {
    const { slug, token } = await seedWikiApiFixture()
    const filler = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod '.repeat(20)
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: `${filler} needle-term ${filler}`,
        title: 'Deep Match Page',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const res = await fetchNativeApi('http://localhost/api/wiki/search?q=needle-term', {
      headers: authHeaders(token, slug),
    })
    const results = await readNativeJson(
      res,
      Schema.Array(Schema.Struct({ excerpt: Schema.String })).pipe(Schema.mutable),
    )
    expect(results).toHaveLength(1)
    /*
     * The match is buried deep in a long page; a static first-250-chars excerpt
     * would never contain it, but a match-anchored snippet does.
     */
    expect(results[0].excerpt).toContain('needle')
    expect(results[0].excerpt).toContain('**')
  })

  /*
   * PROJ-486: BM25 ranking with a title-weight boost — a query matching only the
   * title of one page should rank it above a page where the term only appears deep
   * in a long body.
   */
  test('handles GET /api/wiki/search ranks a title match above a buried body match', async () => {
    const { slug, token } = await seedWikiApiFixture()
    const filler = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod '.repeat(20)
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: `${filler} zylophone ${filler}`,
        title: 'Unrelated Page',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'short body, no repeat term', title: 'Zylophone Guide' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi('http://localhost/api/wiki/search?q=zylophone', {
      headers: authHeaders(token, slug),
    })
    const results = await readNativeJson(res, TitleListResponse)
    expect(results).toHaveLength(2)
    expect(results[0].title).toBe('Zylophone Guide')
  })

  test('handles GET /api/wiki/search supports limit/offset pagination', async () => {
    const { slug, token } = await seedWikiApiFixture()
    await runIndexedInOrder(3, async (index): Promise<void> => {
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'shared-search-term', title: `Paginated Page ${index}` }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
    })
    const page1 = await fetchNativeApi('http://localhost/api/wiki/search?q=shared-search-term&limit=2', {
      headers: authHeaders(token, slug),
    })
    const page1Results = await readNativeJson(page1, IdListResponse)
    expect(page1Results).toHaveLength(2)

    const page2 = await fetchNativeApi('http://localhost/api/wiki/search?q=shared-search-term&limit=2&offset=2', {
      headers: authHeaders(token, slug),
    })
    const page2Results = await readNativeJson(page2, IdListResponse)
    expect(page2Results).toHaveLength(1)
    expect(page2Results.map((resultPage) => resultPage.id)).not.toContain(page1Results[0].id)
    expect(page2Results.map((resultPage) => resultPage.id)).not.toContain(page1Results[1].id)
  })

  test('handles GET /api/wiki/search paginates deterministically when results tie in rank', async () => {
    /*
     * All three pages below match equally (same term, same content shape), so bm25()
     * alone ties -- pagination must fall back to a stable tiebreaker (page id) rather
     * than duplicating or dropping rows across pages. Distinct titles avoid PROJ-483
     * slug-collision 409s; the rate_limit reset avoids tripping the 5-req/window cap
     * (RATE_LIMIT_API_MAX) across the create + fetch calls below.
     */
    expect.hasAssertions()
    const { slug, token } = await seedWikiApiFixture()
    await runIndexedInOrder(3, async (index): Promise<void> => {
      const createRes = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({
          content: 'tie-rank-search-term',
          title: `Tie Rank Page ${index}`,
        }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      expect(createRes.status).toBe(201)
    })
    await resetRateLimits()

    const fetchAll = async (): Promise<{ id: string }[]> => {
      const response = await fetchNativeApi('http://localhost/api/wiki/search?q=tie-rank-search-term&limit=2', {
        headers: authHeaders(token, slug),
      })
      return readNativeJson(response, IdListResponse)
    }

    const first = await fetchAll()
    await resetRateLimits()
    const second = await fetchAll()
    expect(first.map((resultPage) => resultPage.id)).toStrictEqual(second.map((resultPage) => resultPage.id))

    await resetRateLimits()
    const page2 = await fetchNativeApi('http://localhost/api/wiki/search?q=tie-rank-search-term&limit=2&offset=2', {
      headers: authHeaders(token, slug),
    })
    const page2Results = await readNativeJson(page2, IdListResponse)
    const allIds = [...first.map((resultPage) => resultPage.id), ...page2Results.map((resultPage) => resultPage.id)]
    expect(new Set(allIds).size).toBe(allIds.length)
    expect(allIds).toHaveLength(3)
  })

  test('handles GET /api/wiki/search updatedSince filters out pages updated before the cutoff', async () => {
    const { slug, token } = await seedWikiApiFixture()
    const createRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'freshness-cutoff-term', title: 'Stale Match Page' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const created = await readNativeJson(createRes, IdResponse)
    const pageRow = await env.DB.prepare('SELECT updated_at FROM wiki_pages WHERE id = ?')
      .bind(created.id)
      .first<{ updated_at: number }>()
    assert.exists(pageRow)
    const cutoff = pageRow.updated_at + 1000

    const res = await fetchNativeApi(
      `http://localhost/api/wiki/search?q=freshness-cutoff-term&updatedSince=${cutoff}`,
      {
        headers: authHeaders(token, slug),
      },
    )
    await expect(res.json()).resolves.toStrictEqual([])

    const resAll = await fetchNativeApi('http://localhost/api/wiki/search?q=freshness-cutoff-term', {
      headers: authHeaders(token, slug),
    })
    const allResults = await readNativeJson(resAll, IdListResponse)
    expect(allResults).toHaveLength(1)
  })

  test("handles GET /api/wiki/search never returns another workspace's pages", async () => {
    const { slug, token } = await seedWikiApiFixture()
    const other = await seedFixture()
    await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(other.token, other.workspace.slug),
        JSON.stringify({ content: 'cross-tenant-term', title: 'Other Workspace Page' }),
      ),
    )
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'cross-tenant-term', title: 'This Workspace Page' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi('http://localhost/api/wiki/search?q=cross-tenant-term', {
      headers: authHeaders(token, slug),
    })
    const results = await readNativeJson(res, TitleListResponse)
    expect(results).toHaveLength(1)
    expect(results[0].title).toBe('This Workspace Page')
  })

  // PROJ-486: the wiki_fts mirror table must track create/update/delete of wiki_pages.
  describe('wiki_fts index stays in sync', () => {
    test('a newly created page is searchable immediately', async () => {
      const { slug, token } = await seedWikiApiFixture()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'sync-create-term', title: 'Sync Create Page' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      const res = await fetchNativeApi('http://localhost/api/wiki/search?q=sync-create-term', {
        headers: authHeaders(token, slug),
      })
      await expect(res.json()).resolves.toHaveLength(1)
    })

    test("an updated page's new content becomes searchable and old content stops matching", async () => {
      const { slug, token } = await seedWikiApiFixture()
      const createRes = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'before-update-term', title: 'Sync Update Page' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      const created = await readNativeJson(createRes, SlugResponse)

      await fetchNativeApi(`http://localhost/api/wiki/${created.slug}`, {
        body: JSON.stringify({ content: 'after-update-term' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      const oldRes = await fetchNativeApi('http://localhost/api/wiki/search?q=before-update-term', {
        headers: authHeaders(token, slug),
      })
      await expect(oldRes.json()).resolves.toStrictEqual([])

      const newRes = await fetchNativeApi('http://localhost/api/wiki/search?q=after-update-term', {
        headers: authHeaders(token, slug),
      })
      await expect(newRes.json()).resolves.toHaveLength(1)
    })

    test('a deleted page is no longer searchable', async () => {
      await seedWikiApiFixture()
      // Deleting a workspace-level page requires admin/owner (services/wiki.ts).
      const owner = await seedFixture({ role: 'owner' })
      const createRes = await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(owner.token, owner.workspace.slug),
          JSON.stringify({ content: 'sync-delete-term', title: 'Sync Delete Page' }),
        ),
      )
      const created = await readNativeJson(createRes, SlugResponse)

      await fetchNativeApi(`http://localhost/api/wiki/${created.slug}`, {
        headers: authHeaders(owner.token, owner.workspace.slug),
        method: 'DELETE',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki/search?q=sync-delete-term', {
        headers: authHeaders(owner.token, owner.workspace.slug),
      })
      await expect(res.json()).resolves.toStrictEqual([])
    })

    test("a cascade-deleted subtree's pages are no longer searchable", async () => {
      await seedWikiApiFixture()
      const owner = await seedFixture({ role: 'owner' })
      const parentRes = await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(owner.token, owner.workspace.slug),
          JSON.stringify({ content: 'root', title: 'Sync Cascade Parent' }),
        ),
      )
      const parent = await readNativeJson(parentRes, IdAndSlugResponse)
      await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(owner.token, owner.workspace.slug),
          JSON.stringify({
            content: 'sync-cascade-term',
            parentId: parent.id,
            title: 'Sync Cascade Child',
          }),
        ),
      )

      await fetchNativeApi(`http://localhost/api/wiki/${parent.slug}?cascade=true`, {
        headers: authHeaders(owner.token, owner.workspace.slug),
        method: 'DELETE',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki/search?q=sync-cascade-term', {
        headers: authHeaders(owner.token, owner.workspace.slug),
      })
      await expect(res.json()).resolves.toStrictEqual([])
    })
  })

  test('handles PUT /api/wiki/:slug title-only update does not create a revision', async () => {
    const { slug, token } = await seedWikiApiFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'body text', title: 'Original Title' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    await fetchNativeApi('http://localhost/api/wiki/original-title', {
      body: JSON.stringify({ title: 'Renamed Title' }),
      headers: authHeaders(token, slug),
      method: 'PUT',
    })

    const revRes = await fetchNativeApi('http://localhost/api/wiki/original-title/revisions', {
      headers: authHeaders(token, slug),
    })
    const revisions = await readNativeJson(revRes, JsonListResponse)
    expect(revisions).toHaveLength(0)
  })

  test('handles POST /api/wiki returns 400 for invalid input', async () => {
    const { slug, token } = await seedWikiApiFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ title: '' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(400)
  })

  test('project-scoped pages are isolated from workspace-level list', async () => {
    const { slug, token, userId } = await seedWikiApiFixture()
    const { env: fixtureEnv } = await import('./fixture-api.ts')
    const ws = await fixtureEnv.DB.prepare('SELECT id FROM workspaces WHERE slug = ?')
      .bind(slug)
      .first<{ id: string }>()
    assert.exists(ws)
    const project = await seedProject(ws.id, 'WIKI')
    await seedGroupGrant(ws.id, userId, project.id)

    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'scoped', projectId: project.id, title: 'Project Page' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'global', title: 'Workspace Page' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const projectRes = await fetchNativeApi(`http://localhost/api/wiki?projectId=${project.id}`, {
      headers: authHeaders(token, slug),
    })
    const projectPages = await readNativeJson(projectRes, TitleListResponse)
    expect(projectPages).toHaveLength(1)
    expect(projectPages[0].title).toBe('Project Page')

    const allRes = await fetchNativeApi('http://localhost/api/wiki', {
      headers: authHeaders(token, slug),
    })
    const allPages = await readNativeJson(allRes, JsonListResponse)
    expect(allPages).toHaveLength(2)
  })

  test('includeWorkspacePages widens a project scope to workspace-level pages (PROJ-742)', async () => {
    const { seedWikiPageRow, slug, token, userId } = await seedWikiApiFixture()
    const ws = await env.DB.prepare('SELECT id FROM workspaces WHERE slug = ?').bind(slug).first<{ id: string }>()
    assert.exists(ws)
    const project = await seedProject(ws.id, 'WIDEN')
    const other = await seedProject(ws.id, 'OTHER')
    await seedGroupGrant(ws.id, userId, project.id)
    await seedGroupGrant(ws.id, userId, other.id)
    await seedWikiPageRow({
      pageSlug: 'scoped-page',
      pageWorkspaceId: ws.id,
      projectId: project.id,
      title: 'Scoped Page',
    })
    await seedWikiPageRow({
      pageSlug: 'shared-page',
      pageWorkspaceId: ws.id,
      // oxlint-disable-next-line unicorn/no-null -- A workspace-wide wiki page binds SQL NULL to project_id.
      projectId: null,
      title: 'Shared Page',
    })
    await seedWikiPageRow({
      pageSlug: 'other-page',
      pageWorkspaceId: ws.id,
      projectId: other.id,
      title: 'Other Project Page',
    })

    const strictRes = await fetchNativeApi(`http://localhost/api/wiki?projectId=${project.id}`, {
      headers: authHeaders(token, slug),
    })
    const strictPages = await readNativeJson(strictRes, TitleListResponse)
    expect(strictPages.map((page) => page.title)).toStrictEqual(['Scoped Page'])

    const widenedRes = await fetchNativeApi(
      `http://localhost/api/wiki?projectId=${project.id}&includeWorkspacePages=1`,
      {
        headers: authHeaders(token, slug),
      },
    )
    const widenedPages = await readNativeJson(widenedRes, TitleListResponse)
    expect(widenedPages.map((page) => page.title).toSorted()).toStrictEqual(['Scoped Page', 'Shared Page'])

    const treeRes = await fetchNativeApi(
      `http://localhost/api/wiki/tree?projectId=${project.id}&includeWorkspacePages=1`,
      {
        headers: authHeaders(token, slug),
      },
    )
    const treePages = await readNativeJson(treeRes, TitleListResponse)
    expect(treePages.map((page) => page.title).toSorted()).toStrictEqual(['Scoped Page', 'Shared Page'])
  })

  test("includeWorkspacePages still hides a project the caller isn't granted (PROJ-742)", async () => {
    const { seedWikiPageRow, slug, token } = await seedWikiApiFixture()
    const ws = await env.DB.prepare('SELECT id FROM workspaces WHERE slug = ?').bind(slug).first<{ id: string }>()
    assert.exists(ws)
    const ungranted = await seedProject(ws.id, 'UNGRANTED')
    await seedWikiPageRow({
      pageSlug: 'ungranted-shared-page',
      pageWorkspaceId: ws.id,
      // oxlint-disable-next-line unicorn/no-null -- A workspace-wide wiki page binds SQL NULL to project_id.
      projectId: null,
      title: 'Shared Page',
    })
    await seedWikiPageRow({
      pageSlug: 'secret-page',
      pageWorkspaceId: ws.id,
      projectId: ungranted.id,
      title: 'Secret Page',
    })

    const res = await fetchNativeApi(`http://localhost/api/wiki?projectId=${ungranted.id}&includeWorkspacePages=1`, {
      headers: authHeaders(token, slug),
    })
    const sharedPages = await readNativeJson(res, TitleListResponse)
    expect(sharedPages.map((page) => page.title)).toStrictEqual(['Shared Page'])
  })

  test('handles POST /api/wiki stores projectId and GET returns it', async () => {
    const { slug, token, userId } = await seedWikiApiFixture()
    const { env: fixtureEnv } = await import('./fixture-api.ts')
    const ws = await fixtureEnv.DB.prepare('SELECT id FROM workspaces WHERE slug = ?')
      .bind(slug)
      .first<{ id: string }>()
    assert.exists(ws)
    const project = await seedProject(ws.id, 'P2')
    await seedGroupGrant(ws.id, userId, project.id)

    const createRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'content', projectId: project.id, title: 'Scoped Doc' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(createRes.status).toBe(201)
    const created = await readNativeJson(
      createRes,
      Schema.Struct({ projectId: Schema.Union([Schema.String, Schema.Null]), slug: Schema.String }),
    )
    expect(created.projectId).toBe(project.id)

    const getRes = await fetchNativeApi(`http://localhost/api/wiki/${created.slug}`, {
      headers: authHeaders(token, slug),
    })
    const page = await readNativeJson(getRes, Schema.Struct({ project_id: Schema.Union([Schema.String, Schema.Null]) }))
    expect(page.project_id).toBe(project.id)
  })

  test('handles POST /api/wiki creates a nested page with parentId', async () => {
    const { slug, token } = await seedWikiApiFixture()
    const parentRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'parent content', title: 'Parent' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(parentRes.status).toBe(201)
    const parent = await readNativeJson(parentRes, IdAndSlugResponse)

    const childRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'child content', parentId: parent.id, title: 'Child' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(childRes.status).toBe(201)
    const child = await readNativeJson(childRes, IdAndSlugResponse)

    const getRes = await fetchNativeApi(`http://localhost/api/wiki/${child.slug}`, {
      headers: authHeaders(token, slug),
    })
    const page = await readNativeJson(getRes, Schema.Struct({ parent_id: Schema.String }))
    expect(page.parent_id).toBe(parent.id)
  })

  test('handles POST /api/wiki rejects when max nesting depth (5) is exceeded', async () => {
    expect.hasAssertions()
    const { slug, token } = await seedWikiApiFixture()
    const parentId = await seedPageChain(authHeaders(token, slug), 'Level', 5)

    // Reset rate limit so the validation check (not the limiter) fires on the 6th request.
    await resetRateLimits()

    // Level 6 must be rejected (parent is at depth 5 → child would be depth 6)
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: '', parentId, title: 'Too deep' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(400)
    const bodyShape = Schema.Struct({
      error: Schema.Struct({ formErrors: Schema.Array(Schema.String).pipe(Schema.mutable) }),
    })
    const body = await readNativeJson(res, bodyShape)
    expect(body.error.formErrors[0]).toMatch(/Maximum wiki nesting depth/u)
  })

  test('handles PUT /api/wiki/:slug rejects a reparent whose moved SUBTREE would exceed max depth (PROJ-820)', async () => {
    // Build a 4-level chain: L0 -> L1 -> L2 -> L3 (L3 sits at depth 3).
    expect.hasAssertions()
    const { slug, token } = await seedWikiApiFixture()
    const l3Id = await seedPageChain(authHeaders(token, slug), 'Chain', 4)

    await resetRateLimits()

    // Build a separate 3-level subtree: A -> A1 -> A2 (A has height 2).
    const aRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: '', title: 'Subtree Root A' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(aRes.status).toBe(201)
    const responseBody = await readNativeJson(aRes, IdAndSlugResponse)

    await resetRateLimits()
    const a1Res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: '', parentId: responseBody.id, title: 'Subtree A1' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(a1Res.status).toBe(201)
    const a1 = await readNativeJson(a1Res, IdResponse)

    await resetRateLimits()
    const a2Res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: '', parentId: a1.id, title: 'Subtree A2' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(a2Res.status).toBe(201)

    await resetRateLimits()

    /*
     * Moving A (height 2) under L3 (depth 3) would put A2 at depth 3+1+2 = 6, which
     * exceeds the max nesting depth of 5 (indices 0..4) even though A's OWN new depth
     * (4) is within range — the check must look at the whole subtree, not just A.
     */
    const moveRes = await fetchNativeApi(`http://localhost/api/wiki/${responseBody.slug}`, {
      body: JSON.stringify({ parentId: l3Id }),
      headers: authHeaders(token, slug),
      method: 'PUT',
    })
    expect(moveRes.status).toBe(400)
    const moveBodyShape = Schema.Struct({
      error: Schema.Struct({ formErrors: Schema.Array(Schema.String).pipe(Schema.mutable) }),
    })
    const moveBody = await readNativeJson(moveRes, moveBodyShape)
    expect(moveBody.error.formErrors[0]).toMatch(/Maximum wiki nesting depth/u)
  })

  test("handles PUT /api/wiki/:slug doesn't hang when a legacy parent_id cycle exists in the subtree being moved (PROJ-820)", async () => {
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
    expect(xRes.status).toBe(201)
    const responseBody = await readNativeJson(xRes, IdAndSlugResponse)

    await resetRateLimits()
    const yRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: '', parentId: responseBody.id, title: 'Cycle Y' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(yRes.status).toBe(201)
    const cycleChild = await readNativeJson(yRes, IdResponse)

    // Seed the cycle: X's parent is now Y (Y's parent is already X).
    await env.DB.prepare('UPDATE wiki_pages SET parent_id = ? WHERE id = ?').bind(cycleChild.id, responseBody.id).run()

    await resetRateLimits()
    const otherRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: '', title: 'Cycle New Parent' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(otherRes.status).toBe(201)
    const other = await readNativeJson(otherRes, IdResponse)

    await resetRateLimits()
    /*
     * Moving X under `other` computes getSubtreeHeight(X), which walks into the X<->Y
     * cycle. This must resolve promptly (reject or succeed), never hang.
     */
    const moveRes = await fetchNativeApi(`http://localhost/api/wiki/${responseBody.slug}`, {
      body: JSON.stringify({ parentId: other.id }),
      headers: authHeaders(token, slug),
      method: 'PUT',
    })
    expect([200, 400]).toContain(moveRes.status)
  }, 10_000)

  test('handles GET /api/wiki/tree returns nested structure', async () => {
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
    expect(treeRes.status).toBe(200)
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
    expect(rootNode.children).toHaveLength(1)
    expect(rootNode.children[0].id).toBe(child.id)
    expect(rootNode.children[0].children).toHaveLength(0)
  })

  test('handles PUT /api/wiki/:slug reparents a page via parentId', async () => {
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
      body: JSON.stringify({ parentId: responseBody.id }),
      headers: authHeaders(token, slug),
      method: 'PUT',
    })
    expect(updateRes.status).toBe(200)

    const getRes = await fetchNativeApi(`http://localhost/api/wiki/${childPage.slug}`, {
      headers: authHeaders(token, slug),
    })
    const page = await readNativeJson(getRes, Schema.Struct({ parent_id: Schema.String }))
    expect(page.parent_id).toBe(responseBody.id)
  })

  test("handles DELETE /api/wiki/:slug (default) promotes children to the deleted page's parent (PROJ-238)", async () => {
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
    expect(delRes.status).toBe(200)
    await expect(delRes.json()).resolves.toStrictEqual({ deletedCount: 1, linkedByCount: 0, ok: true })

    const childPageRes = await fetchNativeApi(`http://localhost/api/wiki/${child.slug}`, {
      headers: ownerHeaders,
    })
    const childPage = await readNativeJson(childPageRes, Schema.Struct({ parent_id: Schema.String }))
    expect(childPage.parent_id).toBe(grandparent.id)
  })

  test('handles DELETE /api/wiki/:slug?cascade=true removes the page and its whole subtree', async () => {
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
    expect(delRes.status).toBe(200)
    await expect(delRes.json()).resolves.toStrictEqual({ deletedCount: 3, linkedByCount: 0, ok: true })

    await resetRateLimits()
    await runInOrder([parent.slug, child.slug, grandchild.slug], async (pageSlug): Promise<void> => {
      const res = await fetchNativeApi(`http://localhost/api/wiki/${pageSlug}`, {
        headers: ownerHeaders,
      })
      expect(res.status).toBe(404)
    })
  })

  test('handles DELETE :slug trashes the page, leaving its R2 attachment until purge (PROJ-426/496)', async () => {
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
    expect(delRes.status).toBe(200)

    /*
     * PROJ-496: R2 cleanup moved to purge time — a soft-deleted page's attachment
     * object/row must still exist (e.g. so undelete leaves the page fully intact).
     */
    await expect(env.R2.get(r2Key)).resolves.not.toBeNull()
    const row = await env.DB.prepare('SELECT id FROM attachments WHERE id = ?').bind(attachmentId).first()
    expect(row).not.toBeNull()
  })

  test('handles DELETE ?cascade=true trashes the subtree, leaving R2 attachments until purge (PROJ-426/496)', async () => {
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
    expect(delRes.status).toBe(200)

    await expect(env.R2.get(parentFile.r2Key)).resolves.not.toBeNull()
    await expect(env.R2.get(childFile.r2Key)).resolves.not.toBeNull()
  })

  test('handles DELETE /api/wiki/:slug returns 403 for viewer role', async () => {
    const { slug, token } = await seedWikiApiFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'secret', title: 'Protected Page' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const { env: fixtureEnv } = await import('./fixture-api.ts')
    const {
      seedUser: seedWikiUser,
      seedMember: seedWikiMember,
      seedToken: seedWikiToken,
    } = await import('./helpers.ts')
    const ws = await fixtureEnv.DB.prepare('SELECT id FROM workspaces WHERE slug = ?')
      .bind(slug)
      .first<{ id: string }>()
    const uuid = await runTestEffect(fixtureUuid)
    const viewerUser = await seedWikiUser(`viewer-wiki-${uuid.slice(0, 8)}@example.com`)
    assert.exists(ws)
    await seedWikiMember(ws.id, viewerUser.id, 'viewer')
    const viewerToken = await seedWikiToken(ws.id, viewerUser.id)

    const delRes = await fetchNativeApi('http://localhost/api/wiki/protected-page', {
      headers: authHeaders(viewerToken, slug),
      method: 'DELETE',
    })
    expect(delRes.status).toBe(403)
  })
})

describe('wiki role guards', () => {
  test('viewer cannot create a wiki page (403)', async () => {
    const roles = await seedWorkspaceRoles()

    const res = await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.viewer.token, roles.workspace.slug),
        JSON.stringify({ content: 'test', title: 'Viewer Page' }),
      ),
    )
    expect(res.status).toBe(403)
  })

  test('viewer cannot update a wiki page (403)', async () => {
    const roles = await seedWorkspaceRoles()

    const createRes = await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.member.token, roles.workspace.slug),
        JSON.stringify({ content: 'original', title: 'Member Page' }),
      ),
    )
    const { slug: pageSlug } = await readNativeJson(createRes, SlugResponse)

    const updateRes = await fetchNativeApi(
      `http://localhost/api/wiki/${pageSlug}`,
      requestOptionsWithBody(
        'PUT',
        authHeaders(roles.viewer.token, roles.workspace.slug),
        JSON.stringify({ content: 'hacked' }),
      ),
    )
    expect(updateRes.status).toBe(403)
  })

  test('member cannot delete a wiki page (403)', async () => {
    const roles = await seedWorkspaceRoles()

    const createRes = await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.member.token, roles.workspace.slug),
        JSON.stringify({ content: 'content', title: 'Member Deletable' }),
      ),
    )
    const { slug: pageSlug } = await readNativeJson(createRes, SlugResponse)

    const deleteRes = await fetchNativeApi(`http://localhost/api/wiki/${pageSlug}`, {
      headers: authHeaders(roles.member.token, roles.workspace.slug),
      method: 'DELETE',
    })
    expect(deleteRes.status).toBe(403)
  })

  test('admin can delete a wiki page', async () => {
    const roles = await seedWorkspaceRoles()

    const createRes = await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.member.token, roles.workspace.slug),
        JSON.stringify({ content: 'content', title: 'Admin Target' }),
      ),
    )
    const { slug: pageSlug } = await readNativeJson(createRes, SlugResponse)

    const deleteRes = await fetchNativeApi(`http://localhost/api/wiki/${pageSlug}`, {
      headers: authHeaders(roles.owner.token, roles.workspace.slug),
      method: 'DELETE',
    })
    expect(deleteRes.status).toBe(200)
  })
})
