import { beforeEach, describe, expect, test } from '@effect/vitest'
import { String, Predicate } from 'effect'

import { wikiPagesRoutes } from '#api/routes/wiki-pages.ts'
import { wikiRoutes } from '#api/routes/wiki.ts'
import { RESERVED_WIKI_SLUGS } from '#commands/wiki.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import m0060 from '#migrations/0060_wiki_reserved_slug_rename.sql?raw'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { IdResponse, SlugResponse, readNativeJson } from './response-json.ts'

interface WikiSlugTestContext {
  wikiFixture: { slug: string; token: string; userId: string; workspaceId: string }
}

const applyReservedSlugMigration = async function applyReservedSlugMigration(): Promise<void> {
  const statements = m0060
    .replaceAll(/--[^\n]*/gu, '')
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean)
  await runInOrder(statements, async (stmt): Promise<void> => {
    await env.DB.prepare(stmt).run()
  })
}

/*
 * PROJ-811: every fixed first path segment under /api/wiki is matched before the /:slug
 * catch-all, so a page with that slug could never load.
 */
const slugOf = async (id: string): Promise<undefined | string> => {
  const page = await env.DB.prepare('SELECT slug FROM wiki_pages WHERE id = ?').bind(id).first<{
    slug: string
  }>()
  return page?.slug
}

describe('wiki router reserved paths', () => {
  test('reserves every fixed first segment registered on the wiki router', () => {
    const fixedSegments = new Set(
      [...wikiRoutes, ...wikiPagesRoutes]
        .filter((route) => route.path.startsWith('/api/wiki/'))
        .map((route) => route.path.split('/')[3])
        .filter((segment) => Predicate.isString(segment))
        .filter((seg) => String.isNonEmpty(seg))
        .filter((seg) => !seg.startsWith(':'))
        .filter((seg) => seg !== '*'),
    )

    expect(fixedSegments.size).toBeGreaterThan(5)

    const missing = [...fixedSegments].filter((seg) => !RESERVED_WIKI_SLUGS.has(seg))

    expect(missing).toStrictEqual([])
  })
})

describe('reserved wiki slugs (PROJ-811)', () => {
  beforeEach<WikiSlugTestContext>(async (context) => {
    const fixture = await seedFixture({ role: 'admin' })
    const { token } = fixture
    const { slug } = fixture.workspace
    const workspaceId = fixture.workspace.id
    const userId = fixture.user.id
    context.wikiFixture = { slug, token, userId, workspaceId }
  })

  test<WikiSlugTestContext>('auto-slugs a reserved title with a -page suffix, and the page loads', async ({
    wikiFixture: { slug, token },
  }) => {
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'body', title: 'Search' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(201)

    const page = await readNativeJson(res, SlugResponse)

    expect(page.slug).toBe('search-page')

    const get = await fetchNativeApi(`http://localhost/api/wiki/${page.slug}`, {
      headers: authHeaders(token, slug),
    })

    expect(get.status).toBe(200)
  })

  test<WikiSlugTestContext>('rejects choosing a reserved slug explicitly, on create and on rename', async ({
    wikiFixture: { slug, token },
  }) => {
    const created = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ slug: 'trash', title: 'Bin' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(created.status).toBe(400)

    const ok = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ title: 'Plain' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const page = await readNativeJson(ok, IdResponse)
    const renamed = await fetchNativeApi(`http://localhost/api/wiki/${page.id}`, {
      body: JSON.stringify({ slug: 'tree' }),
      headers: authHeaders(token, slug),
      method: 'PUT',
    })

    expect(renamed.status).toBe(400)
  })
})

describe('reserved wiki slugs (PROJ-811) (continued)', () => {
  beforeEach<WikiSlugTestContext>(async (context) => {
    const fixture = await seedFixture({ role: 'admin' })
    const { token } = fixture
    const { slug } = fixture.workspace
    const workspaceId = fixture.workspace.id
    const userId = fixture.user.id
    context.wikiFixture = { slug, token, userId, workspaceId }
  })

  test<WikiSlugTestContext>('migration 0060 renames existing pages off reserved slugs, trashed ones included', async ({
    wikiFixture: { userId, workspaceId },
  }) => {
    const now = currentEpochSeconds()
    const insert = async (pageSlug: string): Promise<{ id: string; stmt: D1PreparedStatement }> => {
      const id = await runTestEffect(fixtureUuid)
      return {
        id,
        stmt: env.DB.prepare(
          `INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content,
					 parent_id, created_by_id, updated_by_id, created_at, updated_at, deleted_at)
					 VALUES (?, ?, NULL, ?, ?, '', NULL, ?, ?, ?, ?, NULL)`,
        ).bind(id, workspaceId, pageSlug, pageSlug, userId, userId, now, now),
      }
    }
    const search = await insert('search')
    const exportPage = await insert('export')
    // Forces the second pass
    const exportTaken = await insert('export-page')
    const trashed = await insert('trash')
    await env.DB.batch([
      search.stmt,
      exportPage.stmt,
      exportTaken.stmt,
      trashed.stmt,
      env.DB.prepare('UPDATE wiki_pages SET deleted_at = ? WHERE id = ?').bind(now, trashed.id),
    ])

    await applyReservedSlugMigration()

    await expect(slugOf(search.id)).resolves.toBe('search-page')
    await expect(slugOf(exportTaken.id)).resolves.toBe('export-page')
    await expect(slugOf(exportPage.id)).resolves.toBe(`export-page-${exportPage.id.replaceAll('-', '').slice(0, 8)}`)
    await expect(slugOf(trashed.id)).resolves.toBe('trash-page')

    const reservedLeft = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM wiki_pages WHERE workspace_id = ? AND slug IN (${[...RESERVED_WIKI_SLUGS]
        .map(() => '?')
        .join(',')})`,
    )
      .bind(workspaceId, ...RESERVED_WIKI_SLUGS)
      .first<{ n: number }>()

    expect(reservedLeft?.n).toBe(0)
  })
})
