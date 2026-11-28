import { Schema } from 'effect'
import { expect, assert, describe, test } from 'vite-plus/test'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedProject, seedGroupGrant, seedFixture } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import {
  readNativeJson,
  IdAndSlugResponse,
  JsonListResponse,
  SlugResponse,
  IdResponse,
  TitleListResponse,
} from './response-json.ts'
import type { WikiCase } from './wiki-api-fixture.ts'
import { postWikiPage } from './wiki-api-fixture.ts'
import {
  searchByKeyword,
  exposeAbsentFreshness,
  validateSearchStatus,
  searchWithoutQuery,
  highlightSnippet,
  rankTitleMatches,
  paginateSearch,
  stabilizeTiedRanks,
  filterUpdatedSince,
  isolateWorkspaceSearch,
  indexCreatedPage,
  reindexUpdatedContent,
  unindexDeletedPage,
  unindexCascadedPages,
} from './wiki-api-search-cases.ts'
import {
  createChildPage,
  rejectDeepChild,
  rejectDeepReparent,
  handleLegacyCycle,
  readPageTree,
  reparentPage,
  promoteChildren,
  deleteSubtree,
  retainPageAttachment,
  retainSubtreeAttachments,
} from './wiki-api-tree-cases.ts'
import { seedWikiApiFixture } from './wiki-fixture.ts'

const pageCreationCases: WikiCase[] = [
  [
    'handles GET /api/wiki returns empty list initially',
    async (): Promise<void> => {
      const { slug, token } = await seedWikiApiFixture()
      const res = await fetchNativeApi('http://localhost/api/wiki', {
        headers: authHeaders(token, slug),
      })
      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toStrictEqual([])
    },
  ],
  [
    'handles POST /api/wiki creates a page',
    async (): Promise<void> => {
      const { slug, token } = await seedWikiApiFixture()
      const res = await postWikiPage({ content: '# Welcome', title: 'Getting Started' }, authHeaders(token, slug))
      expect(res.status).toBe(201)
      const body = await readNativeJson(res, IdAndSlugResponse)
      expect(body.slug).toBe('getting-started')
    },
  ],
]

const canonicalUrlsCases: WikiCase[] = [
  [
    'create/get/update/list/tree all expose a resolvable url',
    async (): Promise<void> => {
      const { slug, token } = await seedWikiApiFixture()
      const createRes = await postWikiPage({ content: 'index', title: 'Weekly Updates' }, authHeaders(token, slug))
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
    },
  ],
  [
    'omits projectId from the url for a project-scoped page (slugs are workspace-unique, PROJ-483)',
    async (): Promise<void> => {
      const { slug, token, userId, workspaceId } = await seedWikiApiFixture()
      const project = await seedProject(workspaceId)
      await seedGroupGrant(workspaceId, userId, project.id)
      const createRes = await postWikiPage(
        { content: 'notes', projectId: project.id, title: 'Project Notes' },
        authHeaders(token, slug),
      )
      const created = await readNativeJson(createRes, Schema.Struct({ url: Schema.String }))
      expect(created.url).toBe('/wiki/project-notes')
    },
  ],
]

const pageReadsAndWritesCases: WikiCase[] = [
  [
    "covers PROJ-389: another workspace's owner cannot create a wiki page in this project",
    async (): Promise<void> => {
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
    },
  ],
  [
    'handles GET /api/wiki/:slug retrieves a page by slug',
    async (): Promise<void> => {
      const { slug, token } = await seedWikiApiFixture()
      await postWikiPage({ content: '## System design', title: 'Architecture' }, authHeaders(token, slug))

      const res = await fetchNativeApi('http://localhost/api/wiki/architecture', {
        headers: authHeaders(token, slug),
      })
      expect(res.status).toBe(200)
      const page = await readNativeJson(res, Schema.Struct({ content: Schema.String, title: Schema.String }))
      expect(page.title).toBe('Architecture')
      expect(page.content).toBe('## System design')
    },
  ],
  [
    'handles GET /api/wiki/:slug returns 404 for unknown slug',
    async (): Promise<void> => {
      const { slug, token } = await seedWikiApiFixture()
      const res = await fetchNativeApi('http://localhost/api/wiki/does-not-exist', {
        headers: authHeaders(token, slug),
      })
      expect(res.status).toBe(404)
    },
  ],
  [
    'handles PUT /api/wiki/:slug updates content and saves a revision',
    async (): Promise<void> => {
      const { slug, token } = await seedWikiApiFixture()
      await postWikiPage({ content: 'v1 content', title: 'Versioned' }, authHeaders(token, slug))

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
    },
  ],
  ['handles GET /api/wiki/search finds pages by keyword', searchByKeyword],
  /*
   * PROJ-489 (R7): a page with no verify_interval/status frontmatter signal at all gets
   * `freshness: null` — never fabricated. (R7 landed; full freshness behavior is
   * exercised in the "Wiki freshness model (PROJ-489)" describe block below.)
   */
  [
    'handles GET /api/wiki/search returns freshness: null for a page with no verification signal',
    exposeAbsentFreshness,
  ],
  /*
   * PROJ-513: `type` is freeform (per the PRD) — an arbitrary value like "guide" is a
   * valid filter, just one that (correctly) matches nothing here. `status` stays a
   * closed enum, so an unrecognized value there is still rejected.
   */
  [
    'handles GET /api/wiki/search accepts an arbitrary type filter but rejects an unknown status (PROJ-513)',
    validateSearchStatus,
  ],
  [
    'accepts a custom slug',
    async (): Promise<void> => {
      const { slug, token } = await seedWikiApiFixture()
      const res = await postWikiPage({ content: 'Root page', slug: 'home', title: 'Home' }, authHeaders(token, slug))
      const body = await readNativeJson(res, SlugResponse)
      expect(body.slug).toBe('home')
    },
  ],
  // --- canonical behavior parity tests ---

  [
    'handles GET /api/wiki?parentId= filters to children of that page (PROJ-244)',
    async (): Promise<void> => {
      const { slug, token } = await seedWikiApiFixture()
      const parentRes = await postWikiPage({ content: 'root', title: 'Parent Page' }, authHeaders(token, slug))
      const parent = await readNativeJson(parentRes, IdResponse)

      await postWikiPage({ content: 'child', parentId: parent.id, title: 'Child Page' }, authHeaders(token, slug))
      await postWikiPage({ content: 'sibling', title: 'Unrelated Page' }, authHeaders(token, slug))

      const res = await fetchNativeApi(`http://localhost/api/wiki?parentId=${parent.id}`, {
        headers: authHeaders(token, slug),
      })
      expect(res.status).toBe(200)
      const pages = await readNativeJson(res, TitleListResponse)
      expect(pages).toHaveLength(1)
      expect(pages[0].title).toBe('Child Page')
    },
  ],
  [
    'handles GET /api/wiki returns ALL pages regardless of parent hierarchy',
    async (): Promise<void> => {
      const { slug, token } = await seedWikiApiFixture()
      const parentRes = await postWikiPage({ content: 'root', title: 'Parent Page' }, authHeaders(token, slug))
      const parent = await readNativeJson(parentRes, IdAndSlugResponse)

      await postWikiPage({ content: 'child', parentId: parent.id, title: 'Child Page' }, authHeaders(token, slug))

      const res = await fetchNativeApi('http://localhost/api/wiki', {
        headers: authHeaders(token, slug),
      })
      const pages = await readNativeJson(res, JsonListResponse)
      expect(pages).toHaveLength(2)
    },
  ],
  ['handles GET /api/wiki/search with no query returns empty array', searchWithoutQuery],
  /*
   * PROJ-486: replaces the old "first 250 chars" excerpt with an FTS5 snippet()
   * that is anchored to the actual match and highlighted with ** markers.
   */
  ['handles GET /api/wiki/search snippet is match-anchored and highlighted', highlightSnippet],
  /*
   * PROJ-486: BM25 ranking with a title-weight boost — a query matching only the
   * title of one page should rank it above a page where the term only appears deep
   * in a long body.
   */
  ['handles GET /api/wiki/search ranks a title match above a buried body match', rankTitleMatches],
  ['handles GET /api/wiki/search supports limit/offset pagination', paginateSearch],
  ['handles GET /api/wiki/search paginates deterministically when results tie in rank', stabilizeTiedRanks],
  ['handles GET /api/wiki/search updatedSince filters out pages updated before the cutoff', filterUpdatedSince],
  ["handles GET /api/wiki/search never returns another workspace's pages", isolateWorkspaceSearch],
]

const searchIndexUpdatesCases: WikiCase[] = [
  ['a newly created page is searchable immediately', indexCreatedPage],
  ["an updated page's new content becomes searchable and old content stops matching", reindexUpdatedContent],
  ['a deleted page is no longer searchable', unindexDeletedPage],
  ["a cascade-deleted subtree's pages are no longer searchable", unindexCascadedPages],
]

const workspacePageOperationsCases: WikiCase[] = [
  [
    'handles PUT /api/wiki/:slug title-only update does not create a revision',
    async (): Promise<void> => {
      const { slug, token } = await seedWikiApiFixture()
      await postWikiPage({ content: 'body text', title: 'Original Title' }, authHeaders(token, slug))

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
    },
  ],
  [
    'handles POST /api/wiki returns 400 for invalid input',
    async (): Promise<void> => {
      const { slug, token } = await seedWikiApiFixture()
      const res = await postWikiPage({ title: '' }, authHeaders(token, slug))
      expect(res.status).toBe(400)
    },
  ],
  [
    'project-scoped pages are isolated from workspace-level list',
    async (): Promise<void> => {
      const { slug, token, userId } = await seedWikiApiFixture()
      const { env: fixtureEnv } = await import('./fixture-api.ts')
      const ws = await fixtureEnv.DB.prepare('SELECT id FROM workspaces WHERE slug = ?')
        .bind(slug)
        .first<{ id: string }>()
      assert.exists(ws)
      const project = await seedProject(ws.id, 'WIKI')
      await seedGroupGrant(ws.id, userId, project.id)

      await postWikiPage({ content: 'scoped', projectId: project.id, title: 'Project Page' }, authHeaders(token, slug))
      await postWikiPage({ content: 'global', title: 'Workspace Page' }, authHeaders(token, slug))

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
    },
  ],
  [
    'includeWorkspacePages widens a project scope to workspace-level pages (PROJ-742)',
    async (): Promise<void> => {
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
    },
  ],
  [
    "includeWorkspacePages still hides a project the caller isn't granted (PROJ-742)",
    async (): Promise<void> => {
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
    },
  ],
  [
    'handles POST /api/wiki stores projectId and GET returns it',
    async (): Promise<void> => {
      const { slug, token, userId } = await seedWikiApiFixture()
      const { env: fixtureEnv } = await import('./fixture-api.ts')
      const ws = await fixtureEnv.DB.prepare('SELECT id FROM workspaces WHERE slug = ?')
        .bind(slug)
        .first<{ id: string }>()
      assert.exists(ws)
      const project = await seedProject(ws.id, 'P2')
      await seedGroupGrant(ws.id, userId, project.id)

      const createRes = await postWikiPage(
        { content: 'content', projectId: project.id, title: 'Scoped Doc' },
        authHeaders(token, slug),
      )
      expect(createRes.status).toBe(201)
      const created = await readNativeJson(
        createRes,
        Schema.Struct({ projectId: Schema.Union([Schema.String, Schema.Null]), slug: Schema.String }),
      )
      expect(created.projectId).toBe(project.id)

      const getRes = await fetchNativeApi(`http://localhost/api/wiki/${created.slug}`, {
        headers: authHeaders(token, slug),
      })
      const page = await readNativeJson(
        getRes,
        Schema.Struct({ project_id: Schema.Union([Schema.String, Schema.Null]) }),
      )
      expect(page.project_id).toBe(project.id)
    },
  ],
  ['handles POST /api/wiki creates a nested page with parentId', createChildPage],
  ['handles POST /api/wiki rejects when max nesting depth (5) is exceeded', rejectDeepChild],
  [
    'handles PUT /api/wiki/:slug rejects a reparent whose moved SUBTREE would exceed max depth (PROJ-820)',
    rejectDeepReparent,
  ],
  [
    "handles PUT /api/wiki/:slug doesn't hang when a legacy parent_id cycle exists in the subtree being moved (PROJ-820)",
    handleLegacyCycle,
  ],
  ['handles GET /api/wiki/tree returns nested structure', readPageTree],
  ['handles PUT /api/wiki/:slug reparents a page via parentId', reparentPage],
  [
    "handles DELETE /api/wiki/:slug (default) promotes children to the deleted page's parent (PROJ-238)",
    promoteChildren,
  ],
  ['handles DELETE /api/wiki/:slug?cascade=true removes the page and its whole subtree', deleteSubtree],
  ['handles DELETE :slug trashes the page, leaving its R2 attachment until purge (PROJ-426/496)', retainPageAttachment],
  [
    'handles DELETE ?cascade=true trashes the subtree, leaving R2 attachments until purge (PROJ-426/496)',
    retainSubtreeAttachments,
  ],
  [
    'handles DELETE /api/wiki/:slug returns 403 for viewer role',
    async (): Promise<void> => {
      const { slug, token } = await seedWikiApiFixture()
      await postWikiPage({ content: 'secret', title: 'Protected Page' }, authHeaders(token, slug))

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
    },
  ],
]

describe('wiki API', () => {
  test.for(pageCreationCases)('%s', async ([, run]) => {
    expect.hasAssertions()
    await run()
  })

  describe('canonical page url (PROJ-307)', () => {
    test.for(canonicalUrlsCases)('%s', async ([, run]) => {
      expect.hasAssertions()
      await run()
    })
  })

  // oxlint-disable-next-line vitest/no-identical-title -- The %s placeholder expands to each distinct full wiki test title.
  test.for(pageReadsAndWritesCases)('%s', async ([, run]) => {
    expect.hasAssertions()
    await run()
  })

  // PROJ-486: the wiki_fts mirror table must track create/update/delete of wiki_pages.
  describe('wiki_fts index stays in sync', () => {
    test.for(searchIndexUpdatesCases)('%s', async ([, run]) => {
      expect.hasAssertions()
      await run()
    })
  })

  // oxlint-disable-next-line vitest/no-identical-title -- The %s placeholder expands to each distinct full wiki test title.
  test.for(workspacePageOperationsCases)('%s', async ([, run]) => {
    expect.hasAssertions()
    await run()
  })
})
