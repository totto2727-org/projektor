import { expect, describe, test } from '@effect/vitest'
import { Schema } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, toolError, seedFixture } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson, SlugResponse, IdAndSlugResponse } from './response-json.ts'
import type { WikiCase } from './wiki-api-fixture.ts'
import { seedWorkspaceFixture, mcpCall, isMcpError, mcpData } from './wiki-api-fixture.ts'

const slugResolutionCases: WikiCase[] = [
  [
    "handles POST /api/wiki rejects a title that slugifies to an existing page's slug (409)",
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const first = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v1', title: 'Operations' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(first.status).toBe(201)

      const second = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v2', title: 'Operations' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(second.status).toBe(409)
    },
  ],
  [
    'handles POST /api/wiki rejects an explicit slug that collides with an existing page (409)',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v1', title: 'Operations' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v2', slug: 'operations', title: 'Ops Handbook' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(res.status).toBe(409)
    },
  ],
  [
    "handles POST /api/wiki rejects the reserved slug 'view' (PROJ-487, 400)",
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v1', slug: 'view', title: 'View' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(res.status).toBe(400)
    },
  ],
  [
    "handles POST /api/wiki auto-slugs the title 'View' to 'view-page' (PROJ-811)",
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v1', title: 'View' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(res.status).toBe(201)
      await expect(readNativeJson(res, SlugResponse)).resolves.toHaveProperty('slug', 'view-page')
    },
  ],
  [
    "handles PUT /api/wiki/:slug rejects renaming to the reserved slug 'view' (PROJ-487, 400)",
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'g', title: 'Gamma' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki/gamma', {
        body: JSON.stringify({ slug: 'view' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      expect(res.status).toBe(400)
    },
  ],
  [
    "handles POST /api/wiki rejects a slug containing '/' (PROJ-517, 400)",
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v1', slug: 'a/b', title: 'Nested' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(res.status).toBe(400)
    },
  ],
  [
    "handles PUT /api/wiki/:slug rejects renaming to a slug containing '/' (PROJ-517, 400)",
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'd', title: 'Delta' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki/delta', {
        body: JSON.stringify({ slug: 'a/b' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      expect(res.status).toBe(400)
    },
  ],
  [
    'handles POST /api/wiki uses an opaque slug for a non-Latin title (empty derived slug, PROJ-517 #5)',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v1', title: '測試' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(res.status).toBe(201)

      const page = await readNativeJson(res, IdAndSlugResponse)

      expect(page.slug).toMatch(/^page-[0-9a-f]{8}$/u)

      const getRes = await fetchNativeApi(`http://localhost/api/wiki/${page.slug}`, {
        headers: authHeaders(token, slug),
      })
      const fetched = await readNativeJson(getRes, Schema.Struct({ title: Schema.String }))

      expect(fetched.title).toBe('測試')
    },
  ],
  [
    "handles POST /api/wiki uses an opaque slug when derived slug exceeds SlugSchema's 200-char max (PROJ-517)",
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ title: 'a'.repeat(300), content: 'v1' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(res.status).toBe(201)

      const page = await readNativeJson(res, SlugResponse)

      expect(page.slug).toMatch(/^page-[0-9a-f]{8}$/u)
    },
  ],
  [
    "covers MCP create_wiki_page rejects a slug containing '/' (PROJ-517, REST/MCP parity)",
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedWorkspaceFixture()
      const res = await mcpCall(
        workspaceId,
        { arguments: { content: 'v1', slug: 'a/b', title: 'Nested' }, name: 'create_wiki_page' },
        authHeaders(token, slug),
      )

      expect(isMcpError(res)).toBe(false)
      expect(toolError(res)?.code).toBe('validation')
    },
  ],
  [
    "covers MCP update_wiki_page rejects renaming to a slug containing '/' (PROJ-517, REST/MCP parity)",
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedWorkspaceFixture()
      const created = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { content: 'd', title: 'Delta MCP' }, name: 'create_wiki_page' },
          authHeaders(token, slug),
        ),
        SlugResponse,
      )

      const res = await mcpCall(
        workspaceId,
        {
          arguments: fieldsInOrder([
            ['slug', created.slug],
            ['newSlug', 'a/b'],
          ]),
          name: 'update_wiki_page',
        },
        authHeaders(token, slug),
      )

      expect(isMcpError(res)).toBe(false)
      expect(toolError(res)?.code).toBe('validation')
    },
  ],
  [
    'a slashy slug rewritten by the PROJ-517 backfill still resolves, and the old slug redirects (#1)',
    async (): Promise<void> => {
      const { slug, token, userId, workspaceId } = await seedWorkspaceFixture()
      /*
       * Simulate a pre-PROJ-517 row that predates SlugSchema's no-slash rule by
       * inserting directly (SlugSchema would now reject this via the service layer).
       */
      const pageId = await runTestEffect(fixtureUuid)
      const now = currentEpochSeconds()
      await env.DB.prepare(
        `INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content,
				parent_id, created_by_id, updated_by_id, created_at, updated_at)
			 VALUES (?, ?, NULL, ?, ?, ?, NULL, ?, ?, ?, ?)`,
      )
        .bind(
          pageId,
          workspaceId,
          'operations/admin-allow-list',
          'Admin Allow List',
          'content',
          userId,
          userId,
          now,
          now,
        )
        .run()

      /*
       * Apply the same rewrite migration 0050 performs, since the fixture DB's
       * migrations already ran in beforeAll before this row existed.
       */
      const redirectId = await runTestEffect(fixtureUuid)
      await env.DB.prepare(
        `INSERT INTO wiki_redirects (id, workspace_id, old_slug, page_id, created_at) VALUES (?, ?, ?, ?, ?)`,
      )
        .bind(redirectId, workspaceId, 'operations/admin-allow-list', pageId, now)
        .run()
      await env.DB.prepare(`UPDATE wiki_pages SET slug = ? WHERE id = ?`)
        .bind('operations-admin-allow-list', pageId)
        .run()

      const newRes = await fetchNativeApi('http://localhost/api/wiki/operations-admin-allow-list', {
        headers: authHeaders(token, slug),
      })

      expect(newRes.status).toBe(200)

      /*
       * Resolve via MCP's get_wiki_page, passing the old slug as a plain argument
       * (not a URL path segment) — sidesteps any router-level handling of an
       * encoded "/" and tests the redirect-fallback resolution itself.
       */
      const oldPage = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { slug: 'operations/admin-allow-list' }, name: 'get_wiki_page' },
          authHeaders(token, slug),
        ),
        SlugResponse,
      )

      expect(oldPage.slug).toBe('operations-admin-allow-list')
    },
  ],
  [
    "handles POST /api/wiki rejects the reserved slug 'index' (PROJ-487, 400)",
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v1', slug: 'index', title: 'Index' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(res.status).toBe(400)
    },
  ],
  [
    "handles POST /api/wiki auto-slugs the title 'Index' to 'index-page' (PROJ-811)",
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v1', title: 'Index' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(res.status).toBe(201)
      await expect(readNativeJson(res, SlugResponse)).resolves.toHaveProperty('slug', 'index-page')
    },
  ],
  [
    "handles PUT /api/wiki/:slug rejects renaming to the reserved slug 'index' (PROJ-487, 400)",
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'd', title: 'Delta' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki/delta', {
        body: JSON.stringify({ slug: 'index' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      expect(res.status).toBe(400)
    },
  ],
  [
    'handles PUT /api/wiki/:slug renaming the slug creates a redirect; the old slug still resolves',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const createRes = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v1', title: 'Roadmap' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      const created = await readNativeJson(createRes, SlugResponse)

      expect(created.slug).toBe('roadmap')

      const updateRes = await fetchNativeApi('http://localhost/api/wiki/roadmap', {
        body: JSON.stringify({ slug: 'product-roadmap' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      expect(updateRes.status).toBe(200)

      const updated = await readNativeJson(updateRes, Schema.Struct({ url: Schema.String }))

      expect(updated.url).toBe('/wiki/product-roadmap')

      const newRes = await fetchNativeApi('http://localhost/api/wiki/product-roadmap', {
        headers: authHeaders(token, slug),
      })

      expect(newRes.status).toBe(200)

      const oldRes = await fetchNativeApi('http://localhost/api/wiki/roadmap', {
        headers: authHeaders(token, slug),
      })
      const oldPage = await readNativeJson(oldRes, Schema.Struct({ slug: Schema.String, title: Schema.String }))

      expect({ status: oldRes.status, page: oldPage }).toMatchObject({
        status: 200,
        page: { slug: 'product-roadmap', title: 'Roadmap' },
      })
    },
  ],
  [
    'handles PUT /api/wiki/:slug rejects renaming to a slug already used by another page (409)',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'a', title: 'Alpha' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'b', title: 'Beta' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki/beta', {
        body: JSON.stringify({ slug: 'alpha' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      expect(res.status).toBe(409)
    },
  ],
  [
    'redirect chains collapse: renaming a page twice still resolves the original slug in one hop',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v1', title: 'Docs' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      await fetchNativeApi('http://localhost/api/wiki/docs', {
        body: JSON.stringify({ slug: 'docs-v2' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })
      await fetchNativeApi('http://localhost/api/wiki/docs-v2', {
        body: JSON.stringify({ slug: 'docs-v3' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      const originalRes = await fetchNativeApi('http://localhost/api/wiki/docs', {
        headers: authHeaders(token, slug),
      })

      expect(originalRes.status).toBe(200)
      await expect(readNativeJson(originalRes, SlugResponse)).resolves.toHaveProperty('slug', 'docs-v3')

      const intermediateRes = await fetchNativeApi('http://localhost/api/wiki/docs-v2', {
        headers: authHeaders(token, slug),
      })

      expect(intermediateRes.status).toBe(200)
      await expect(readNativeJson(intermediateRes, SlugResponse)).resolves.toHaveProperty('slug', 'docs-v3')
    },
  ],
  [
    'getWikiPage prefers a live page over a stale redirect for a reused slug (never ambiguous)',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'original', title: 'Old Name' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      await fetchNativeApi('http://localhost/api/wiki/old-name', {
        body: JSON.stringify({ slug: 'new-name' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      // "old-name" is now only a redirect. A new page can legitimately claim it.
      const reclaimRes = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'reclaimed', slug: 'old-name', title: 'Reclaimed' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(reclaimRes.status).toBe(201)

      const res = await fetchNativeApi('http://localhost/api/wiki/old-name', {
        headers: authHeaders(token, slug),
      })

      expect(res.status).toBe(200)

      const page = await readNativeJson(res, Schema.Struct({ title: Schema.String }))

      expect(page.title).toBe('Reclaimed')
    },
  ],
  [
    'the same slug in two different workspaces does not conflict',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const other = await seedFixture()

      const first = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'workspace one', title: 'Shared Name' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(first.status).toBe(201)

      const second = await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(other.token, other.workspace.slug),
          JSON.stringify({ content: 'workspace two', title: 'Shared Name' }),
        ),
      )

      expect(second.status).toBe(201)

      const secondPage = await readNativeJson(second, SlugResponse)

      expect(secondPage.slug).toBe('shared-name')
    },
  ],
  [
    'a redirect created in one workspace does not resolve in another workspace',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const other = await seedFixture()

      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v1', title: 'Isolated' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      await fetchNativeApi('http://localhost/api/wiki/isolated', {
        body: JSON.stringify({ slug: 'isolated-renamed' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      // "isolated" is now a redirect in the first workspace only.
      const crossWorkspaceRes = await fetchNativeApi('http://localhost/api/wiki/isolated', {
        headers: authHeaders(other.token, other.workspace.slug),
      })

      expect(crossWorkspaceRes.status).toBe(404)

      // A page in the other workspace is free to use "isolated" as its own live slug.
      const createRes = await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(other.token, other.workspace.slug),
          JSON.stringify({ content: 'other workspace', slug: 'isolated', title: 'Isolated' }),
        ),
      )

      expect(createRes.status).toBe(201)
    },
  ],
  [
    'covers MCP update_wiki_page newSlug renames the slug and old slug resolves via redirect (parity with REST)',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedWorkspaceFixture()
      const created = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { content: 'v1', title: 'Handbook' }, name: 'create_wiki_page' },
          authHeaders(token, slug),
        ),
        SlugResponse,
      )

      expect(created.slug).toBe('handbook')

      const updatedResult = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { newSlug: 'team-handbook', slug: 'handbook' }, name: 'update_wiki_page' },
          authHeaders(token, slug),
        ),
        Schema.Struct({ url: Schema.String }),
      )

      expect(updatedResult.url).toBe('/wiki/team-handbook')

      const oldPage = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { slug: 'handbook' }, name: 'get_wiki_page' },
          authHeaders(token, slug),
        ),
        SlugResponse,
      )

      expect(oldPage.slug).toBe('team-handbook')
    },
  ],
  [
    'covers MCP create_wiki_page rejects a colliding slug with a ConflictError (conflict tool error)',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedWorkspaceFixture()
      await mcpCall(
        workspaceId,
        { arguments: { title: 'Conflict Page' }, name: 'create_wiki_page' },
        authHeaders(token, slug),
      )
      const res = await mcpCall(
        workspaceId,
        { arguments: { title: 'Conflict Page' }, name: 'create_wiki_page' },
        authHeaders(token, slug),
      )

      expect(isMcpError(res)).toBe(false)
      expect(toolError(res)?.code).toBe('conflict')
    },
  ],
]

// PROJ-483: slug uniqueness + rename redirects
describe('wiki slug uniqueness and redirects (PROJ-483)', () => {
  test.for(slugResolutionCases)('%s', async ([, run]) => {
    expect.hasAssertions()

    await run()
  })
})
