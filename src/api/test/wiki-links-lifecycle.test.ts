// PROJ-814: creating, renaming, restoring or purging a page re-resolves OTHER pages'
// [[Target]] links that match its title/slug, without those pages being re-saved.
import { describe, expect, test } from '@effect/vitest'

import type { ServiceCtx } from '#commands/types.ts'
import { purgeExpiredWikiPages } from '#commands/wiki.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'

/*
 * PROJ-238: the test env's RATE_LIMIT_API_MAX is 5 req/window, and each test below fires
 * more than that against one token — reset before every request.
 */
const fetchFresh = async function fetchFresh(url: string, opts?: RequestInit): Promise<Response> {
  await resetRateLimits()
  return fetchNativeApi(url, opts)
}

const createPage = async function createPage(
  { token, slug }: { token: string; slug: string },
  title: string,
  content = '',
): Promise<{ id: string; slug: string }> {
  const res = await fetchFresh('http://localhost/api/wiki', {
    method: 'POST',
    headers: authHeaders(token, slug),
    body: JSON.stringify({ title, content }),
  })

  expect(res.status).toBe(201)

  return res.json()
}

const updatePage = async function updatePage(
  { token, slug: wsSlug }: { token: string; slug: string },
  pageSlug: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  const res = await fetchFresh(`http://localhost/api/wiki/${pageSlug}`, {
    method: 'PUT',
    headers: authHeaders(token, wsSlug),
    body: JSON.stringify(body),
  })

  expect(res.status).toBe(200)

  return res.json()
}

const deletePage = async function deletePage(token: string, wsSlug: string, pageSlug: string): Promise<void> {
  const res = await fetchFresh(`http://localhost/api/wiki/${pageSlug}`, {
    method: 'DELETE',
    headers: authHeaders(token, wsSlug),
  })

  expect(res.status).toBe(200)
}

const undeletePage = async function undeletePage(token: string, wsSlug: string, pageId: string): Promise<void> {
  const res = await fetchFresh(`http://localhost/api/wiki/trash/${pageId}/undelete`, {
    method: 'POST',
    headers: authHeaders(token, wsSlug),
  })

  expect(res.status).toBe(200)
}

const brokenLinks = async function brokenLinks(
  token: string,
  wsSlug: string,
): Promise<{ sourcePageId: string; targetTitle: string }[]> {
  const res = await fetchFresh('http://localhost/api/wiki/broken-links', {
    headers: authHeaders(token, wsSlug),
  })

  expect(res.status).toBe(200)

  return res.json()
}

const backlinks = async function backlinks(
  token: string,
  wsSlug: string,
  pageSlug: string,
): Promise<{ pageId: string; slug: string }[]> {
  const res = await fetchFresh(`http://localhost/api/wiki/${pageSlug}/backlinks`, {
    headers: authHeaders(token, wsSlug),
  })

  expect(res.status).toBe(200)

  return res.json()
}

const hasBacklinkFrom = (entries: Awaited<ReturnType<typeof backlinks>>, source: { id: string }): boolean =>
  entries.some((entry) => entry.pageId === source.id)

const targetOf = async function targetOf(sourceId: string): Promise<string | null | undefined> {
  const row = await env.DB.prepare('SELECT target_page_id AS t FROM wiki_links WHERE source_page_id = ?')
    .bind(sourceId)
    .first<{ t: string | null }>()
  return row?.t
}

const targetsOf = async function targetsOf(sourceId: string): Promise<(string | null)[]> {
  const rows = await env.DB.prepare(
    'SELECT target_page_id AS t FROM wiki_links WHERE source_page_id = ? ORDER BY target_page_id',
  )
    .bind(sourceId)
    .all<{ t: string | null }>()
  return rows.results.map((result) => result.t)
}

describe("covers PROJ-814: lifecycle events re-resolve other pages' wiki links", () => {
  test('create: an unresolved link resolves once the matching page is created', async () => {
    const { workspace, token } = await seedFixture({ role: 'owner' })
    const linker = await createPage({ token, slug: workspace.slug }, 'Linker', 'See [[Onboarding]].')

    const beforeCreate = await brokenLinks(token, workspace.slug)

    expect(beforeCreate).toContainEqual(expect.objectContaining({ sourcePageId: linker.id, targetTitle: 'Onboarding' }))

    const target = await createPage({ token, slug: workspace.slug }, 'Onboarding')

    const afterCreate = await brokenLinks(token, workspace.slug)

    expect(afterCreate.some((brokenLink) => brokenLink.sourcePageId === linker.id)).toBe(false)

    const back = await backlinks(token, workspace.slug, target.slug)

    expect(back.some((backlink) => backlink.pageId === linker.id)).toBe(true)
  })

  test('rename: a link to the old title/slug unresolves, and a rename onto the raw text resolves it', async () => {
    const { workspace, token } = await seedFixture({ role: 'owner' })
    const target = await createPage({ token, slug: workspace.slug }, 'Foo')
    const linker = await createPage({ token, slug: workspace.slug }, 'Linker2', 'See [[Foo]].')

    // Sanity: resolved at creation time (existing per-page resolution).
    expect(hasBacklinkFrom(await backlinks(token, workspace.slug, target.slug), linker)).toBe(true)

    // Rename the target away from "Foo" — the link's raw text no longer matches it.
    await updatePage({ token, slug: workspace.slug }, target.slug, { title: 'Bar' })

    const afterRename = await brokenLinks(token, workspace.slug)

    expect(afterRename).toContainEqual(expect.objectContaining({ sourcePageId: linker.id, targetTitle: 'Foo' }))
    // Slug is unchanged (only the title was renamed) — target.slug still resolves the page.
    expect(hasBacklinkFrom(await backlinks(token, workspace.slug, target.slug), linker)).toBe(false)

    // Rename a THIRD, unrelated page onto "Foo" — it should claim the now-broken link.
    const claimant = await createPage({ token, slug: workspace.slug }, 'Unrelated')
    await updatePage({ token, slug: workspace.slug }, claimant.slug, { title: 'Foo' })

    const afterClaim = await brokenLinks(token, workspace.slug)

    expect(afterClaim.some((brokenLink) => brokenLink.sourcePageId === linker.id)).toBe(false)
    expect(hasBacklinkFrom(await backlinks(token, workspace.slug, claimant.slug), linker)).toBe(true)
  })

  test("restore: a link waiting on a trashed page resolves once it's restored", async () => {
    const { workspace, token } = await seedFixture({ role: 'owner' })
    const target = await createPage({ token, slug: workspace.slug }, 'Vault')
    await deletePage(token, workspace.slug, target.slug)

    // Written while "Vault" is trashed (treated as gone) — the link is unresolved.
    const linker = await createPage({ token, slug: workspace.slug }, 'Linker3', 'See [[Vault]].')
    const beforeRestore = await brokenLinks(token, workspace.slug)

    expect(beforeRestore).toContainEqual(expect.objectContaining({ sourcePageId: linker.id, targetTitle: 'Vault' }))

    await undeletePage(token, workspace.slug, target.id)

    const afterRestore = await brokenLinks(token, workspace.slug)

    expect(afterRestore.some((brokenLink) => brokenLink.sourcePageId === linker.id)).toBe(false)
    expect(hasBacklinkFrom(await backlinks(token, workspace.slug, target.slug), linker)).toBe(true)
  })
})

describe('covers PROJ-814: trash and purge link resolution', () => {
  test('trash: the link is reported broken but keeps its target, so restore brings it back', async () => {
    const { workspace, token } = await seedFixture({ role: 'owner' })
    const target = await createPage({ token, slug: workspace.slug }, 'Doomed')
    const linker = await createPage({ token, slug: workspace.slug }, 'Linker4', 'See [[Doomed]].')

    await deletePage(token, workspace.slug, target.slug)
    const broken = await brokenLinks(token, workspace.slug)

    expect(broken).toContainEqual(expect.objectContaining({ sourcePageId: linker.id, targetTitle: 'Doomed' }))
    await expect(targetOf(linker.id)).resolves.toBe(target.id)

    await undeletePage(token, workspace.slug, target.id)

    expect(hasBacklinkFrom(await backlinks(token, workspace.slug, target.slug), linker)).toBe(true)
  })

  test('purge: links re-point to another live page with the same title, else unresolve', async () => {
    const { workspace, token, user } = await seedFixture({ role: 'owner' })
    const first = await createPage({ token, slug: workspace.slug }, 'Twin')
    // Titles aren't unique (slugs are): make a second "Twin" by renaming.
    const second = await createPage({ token, slug: workspace.slug }, 'Twin two')
    await updatePage({ token, slug: workspace.slug }, second.slug, { title: 'Twin' })
    // Same-second creates would tie; make "first" unambiguously the oldest.
    await env.DB.prepare('UPDATE wiki_pages SET created_at = 1 WHERE id = ?').bind(first.id).run()
    const lone = await createPage({ token, slug: workspace.slug }, 'Lonely')
    const linker = await createPage({ token, slug: workspace.slug }, 'Linker5', '[[Twin]] [[Lonely]]')

    // Oldest page wins a duplicate title.
    await expect(targetsOf(linker.id)).resolves.toStrictEqual([first.id, lone.id].toSorted())

    await runInOrder([first, lone], async (page): Promise<void> => {
      await deletePage(token, workspace.slug, page.slug)
      await env.DB.prepare('UPDATE wiki_pages SET deleted_at = 1 WHERE id = ?').bind(page.id).run()
    })
    const ctx: ServiceCtx = {
      db: env.DB,
      kv: env.KV,
      r2: env.R2,
      workspaceId: workspace.id,
      userId: user.id,
      role: 'owner',
    }
    await runTestEffect(purgeExpiredWikiPages(ctx))
    const rows = await env.DB.prepare(
      'SELECT target_title AS t, target_page_id AS id FROM wiki_links WHERE source_page_id = ?',
    )
      .bind(linker.id)
      .all<{ t: string; id: string | null }>()
    const byTitle = Object.fromEntries(rows.results.map((result) => [result.t, result.id]))

    // oxlint-disable-next-line unicorn/no-null -- A purged target is stored as SQL null in the unresolved link row.
    expect(byTitle).toStrictEqual({ Twin: second.id, Lonely: null })
  })

  test('rename: a URL/slug link keeps its target when the title changes', async () => {
    const { workspace, token } = await seedFixture({ role: 'owner' })
    const target = await createPage({ token, slug: workspace.slug }, 'Foo')
    const byUrl = await createPage({ token, slug: workspace.slug }, 'ByUrl', `[x](/wiki/${target.slug})`)
    const byTitle = await createPage({ token, slug: workspace.slug }, 'ByTitle', '[[Foo]]')
    await updatePage({ token, slug: workspace.slug }, target.slug, { title: 'Bar' })

    // The URL link still points at the page; the [[Foo]] title link no longer matches.
    await expect(targetOf(byUrl.id)).resolves.toBe(target.id)
    await expect(targetOf(byTitle.id)).resolves.toBeNull()
  })
})
