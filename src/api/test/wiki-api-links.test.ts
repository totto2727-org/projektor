import { Schema } from 'effect'
import { expect, describe, test } from 'vite-plus/test'

import { ApiResults } from '#contracts/api-results.ts'
import { currentEpochSeconds } from '#contracts/time.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture, toolError } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import {
  readNativeJson,
  IdAndSlugResponse,
  SlugListResponse,
  SlugResponse,
  JsonListResponse,
  IdResponse,
} from './response-json.ts'
import type { WikiCase, WikiWorkspaceFixture } from './wiki-api-fixture.ts'
import { seedWorkspaceFixture, mcpCall, mcpData, isMcpError } from './wiki-api-fixture.ts'

const seedWikiBacklinkFixture = async function seedWikiBacklinkFixture(): Promise<
  Pick<WikiWorkspaceFixture, 'slug' | 'token'> & {
    createPage: (title: string, content: string) => Promise<{ id: string; slug: string }>
  }
> {
  const { token, slug } = await seedWorkspaceFixture()

  const createPage = async function createPage(title: string, content: string): Promise<{ id: string; slug: string }> {
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content, title }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    return readNativeJson(res, IdAndSlugResponse)
  }

  return { createPage, slug, token }
}

const linkGraphCases: WikiCase[] = [
  [
    '[[Target]] and [[Target|label]] both resolve a backlink to the target page',
    async (): Promise<void> => {
      const { createPage, slug, token } = await seedWikiBacklinkFixture()
      const target = await createPage('Runbook', 'how to page')
      await createPage('Alpha', 'see [[Runbook]] for details')
      await createPage('Beta', 'see [[Runbook|the runbook]] for details')

      const res = await fetchNativeApi(`http://localhost/api/wiki/${target.slug}/backlinks`, {
        headers: authHeaders(token, slug),
      })
      expect(res.status).toBe(200)
      const backlinks = await readNativeJson(
        res,
        Schema.Array(Schema.Struct({ slug: Schema.String, title: Schema.String })).pipe(Schema.mutable),
      )
      expect(backlinks.map((backlink) => backlink.slug).toSorted()).toStrictEqual(['alpha', 'beta'])
    },
  ],
  [
    'a same-workspace wiki URL link resolves a backlink',
    async (): Promise<void> => {
      const { createPage, slug, token } = await seedWikiBacklinkFixture()
      const target = await createPage('Handbook', 'contents')
      await createPage('Gamma', `[link](/wiki/${target.slug})`)

      const res = await fetchNativeApi(`http://localhost/api/wiki/${target.slug}/backlinks`, {
        headers: authHeaders(token, slug),
      })
      const backlinks = await readNativeJson(res, SlugListResponse)
      expect(backlinks.map((backlink) => backlink.slug)).toStrictEqual(['gamma'])
    },
  ],
  [
    "covers PROJ-517/512: a multi-segment /wiki/ URL is never indexed against the first segment's page",
    async (): Promise<void> => {
      const { createPage, slug, token } = await seedWikiBacklinkFixture()
      const operations = await createPage('Operations', 'contents')
      await createPage('Runbook', `[Runbook](/wiki/${operations.slug}/admin-allow-list)`)

      const res = await fetchNativeApi(`http://localhost/api/wiki/${operations.slug}/backlinks`, {
        headers: authHeaders(token, slug),
      })
      const backlinks = await readNativeJson(res, SlugListResponse)
      expect(backlinks).toStrictEqual([])
    },
  ],
  [
    'an absolute cross-host URL is never indexed as a same-workspace link',
    async (): Promise<void> => {
      const { createPage, slug, token } = await seedWikiBacklinkFixture()
      const target = await createPage('Epsilon', 'contents')
      await createPage(
        'Zeta',
        `[external](https://example.com/wiki/${target.slug}) and [also](//other-host/wiki/${target.slug})`,
      )

      const res = await fetchNativeApi(`http://localhost/api/wiki/${target.slug}/backlinks`, {
        headers: authHeaders(token, slug),
      })
      const backlinks = await readNativeJson(res, SlugListResponse)
      expect(backlinks).toStrictEqual([])
    },
  ],
  [
    "covers PROJ-510: a malformed %-escape in a link URL doesn't crash the write; other links still index",
    async (): Promise<void> => {
      const { createPage, slug, token } = await seedWikiBacklinkFixture()
      const runbook = await createPage('Runbook Eta', 'how to page')
      const res = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({
          content: 'see [[Runbook Eta]] and [bad](/wiki?slug=100%) for details',
          title: 'Theta',
        }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      expect(res.status).toBe(201)

      const backlinksRes = await fetchNativeApi(`http://localhost/api/wiki/${runbook.slug}/backlinks`, {
        headers: authHeaders(token, slug),
      })
      const backlinks = await readNativeJson(backlinksRes, SlugListResponse)
      expect(backlinks.map((backlink) => backlink.slug)).toStrictEqual(['theta'])
    },
  ],
  [
    'an unresolved [[Target]] is stored as a broken link, not a backlink',
    async (): Promise<void> => {
      const { createPage, slug, token } = await seedWikiBacklinkFixture()
      await createPage('Delta', 'see [[Nonexistent Page]] for details')

      const brokenRes = await fetchNativeApi('http://localhost/api/wiki/broken-links', {
        headers: authHeaders(token, slug),
      })
      const broken = await readNativeJson(
        brokenRes,
        Schema.Array(Schema.Struct({ sourceSlug: Schema.String, targetTitle: Schema.String })).pipe(Schema.mutable),
      )
      expect(broken).toContainEqual(expect.objectContaining({ sourceSlug: 'delta', targetTitle: 'Nonexistent Page' }))
    },
  ],
  [
    'get_backlinks (MCP) returns the same result as REST',
    async (): Promise<void> => {
      await seedWikiBacklinkFixture()
      const fixture = await seedFixture()
      const targetResponse = await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(fixture.token, fixture.workspace.slug),
          JSON.stringify({ content: 'x', title: 'MCP Target' }),
        ),
      )
      const target = await readNativeJson(targetResponse, SlugResponse)
      await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(fixture.token, fixture.workspace.slug),
          JSON.stringify({ content: '[[MCP Target]]', title: 'MCP Source' }),
        ),
      )

      const result = await mcpCall<{ content: { text: string }[] }>(
        fixture.workspace.id,
        { arguments: { slug: target.slug }, name: 'get_backlinks' },
        authHeaders(fixture.token, fixture.workspace.slug),
      )
      const backlinks = mcpData(result, SlugListResponse)
      expect(backlinks).toStrictEqual([expect.objectContaining({ slug: 'mcp-source' })])
    },
  ],
  [
    'list_broken_wiki_links (MCP) matches REST',
    async (): Promise<void> => {
      await seedWikiBacklinkFixture()
      const fixture = await seedFixture()
      await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(fixture.token, fixture.workspace.slug),
          JSON.stringify({ content: '[[Missing Target]]', title: 'Epsilon' }),
        ),
      )

      const result = await mcpCall<{ content: { text: string }[] }>(
        fixture.workspace.id,
        { arguments: {}, name: 'list_broken_wiki_links' },
        authHeaders(fixture.token, fixture.workspace.slug),
      )
      const broken = mcpData(result, Schema.Array(Schema.Struct({ targetTitle: Schema.String })).pipe(Schema.mutable))
      expect(broken).toContainEqual(expect.objectContaining({ targetTitle: 'Missing Target' }))
    },
  ],
  [
    "renaming the target page's slug doesn't break an existing backlink (id-backed)",
    async (): Promise<void> => {
      const { createPage, slug, token } = await seedWikiBacklinkFixture()
      const target = await createPage('Original Name', 'content')
      await createPage('Linker', 'see [[Original Name]]')

      await fetchNativeApi(`http://localhost/api/wiki/${target.slug}`, {
        body: JSON.stringify({ slug: 'renamed-slug' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki/renamed-slug/backlinks', {
        headers: authHeaders(token, slug),
      })
      const backlinks = await readNativeJson(res, SlugListResponse)
      expect(backlinks.map((backlink) => backlink.slug)).toStrictEqual(['linker'])
    },
  ],
  [
    'editing content to remove a link removes the backlink; a new link adds one',
    async (): Promise<void> => {
      const { createPage, slug, token } = await seedWikiBacklinkFixture()
      const target = await createPage('Stable Target', 'x')
      const linker = await createPage('Changing Source', 'see [[Stable Target]]')

      const linkedResponse = await fetchNativeApi(`http://localhost/api/wiki/${target.slug}/backlinks`, {
        headers: authHeaders(token, slug),
      })
      await expect(readNativeJson(linkedResponse, JsonListResponse)).resolves.toHaveLength(1)

      await fetchNativeApi(`http://localhost/api/wiki/${linker.slug}`, {
        body: JSON.stringify({ content: 'no more links here' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      const unlinkedResponse = await fetchNativeApi(`http://localhost/api/wiki/${target.slug}/backlinks`, {
        headers: authHeaders(token, slug),
      })
      await expect(unlinkedResponse.json()).resolves.toStrictEqual([])
    },
  ],
  [
    'a title-only update (no content change) leaves the link graph untouched',
    async (): Promise<void> => {
      const { createPage, slug, token } = await seedWikiBacklinkFixture()
      const target = await createPage('Untouched Target', 'x')
      const linker = await createPage('Title Change Source', 'see [[Untouched Target]]')

      await fetchNativeApi(`http://localhost/api/wiki/${linker.slug}`, {
        body: JSON.stringify({ title: 'Renamed Title Only' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      const res = await fetchNativeApi(`http://localhost/api/wiki/${target.slug}/backlinks`, {
        headers: authHeaders(token, slug),
      })
      const backlinks = await readNativeJson(res, SlugListResponse)
      expect(backlinks.map((backlink) => backlink.slug)).toStrictEqual(['title-change-source'])
    },
  ],
  [
    'handles DELETE surfaces linkedByCount as a non-blocking warning and still deletes the page',
    async (): Promise<void> => {
      await seedWikiBacklinkFixture()
      const owner = await seedFixture({ role: 'owner' })
      const targetResponse = await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(owner.token, owner.workspace.slug),
          JSON.stringify({ content: 'x', title: 'Linked Target' }),
        ),
      )
      const target = await readNativeJson(targetResponse, SlugResponse)
      await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(owner.token, owner.workspace.slug),
          JSON.stringify({ content: '[[Linked Target]]', title: 'Linker One' }),
        ),
      )

      const res = await fetchNativeApi(`http://localhost/api/wiki/${target.slug}`, {
        headers: authHeaders(owner.token, owner.workspace.slug),
        method: 'DELETE',
      })
      expect(res.status).toBe(200)
      const body = await readNativeJson(res, Schema.Struct({ linkedByCount: Schema.Number, ok: Schema.Boolean }))
      expect(body.linkedByCount).toBe(1)

      const getRes = await fetchNativeApi(`http://localhost/api/wiki/${target.slug}`, {
        headers: authHeaders(owner.token, owner.workspace.slug),
      })
      expect(getRes.status).toBe(404)

      /*
       * The now-deleted target turns the surviving linker's outgoing link into a broken
       * link (target_page_id set null) rather than silently vanishing.
       */
      const brokenRes = await fetchNativeApi('http://localhost/api/wiki/broken-links', {
        headers: authHeaders(owner.token, owner.workspace.slug),
      })
      const broken = await readNativeJson(
        brokenRes,
        Schema.Array(Schema.Struct({ targetTitle: Schema.String })).pipe(Schema.mutable),
      )
      expect(broken).toContainEqual(expect.objectContaining({ targetTitle: 'Linked Target' }))
    },
  ],
  [
    'cascade-deleting a subtree cleans up outgoing links for every deleted page',
    async (): Promise<void> => {
      await seedWikiBacklinkFixture()
      const owner = await seedFixture({ role: 'owner' })
      const parentRes = await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(owner.token, owner.workspace.slug),
          JSON.stringify({ content: '[[Nonexistent A]]', title: 'Cascade Parent' }),
        ),
      )
      const parent = await readNativeJson(parentRes, IdAndSlugResponse)
      await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(owner.token, owner.workspace.slug),
          JSON.stringify({
            content: '[[Nonexistent B]]',
            parentId: parent.id,
            title: 'Cascade Child',
          }),
        ),
      )

      await fetchNativeApi(`http://localhost/api/wiki/${parent.slug}?cascade=true`, {
        headers: authHeaders(owner.token, owner.workspace.slug),
        method: 'DELETE',
      })

      const brokenRes = await fetchNativeApi('http://localhost/api/wiki/broken-links', {
        headers: authHeaders(owner.token, owner.workspace.slug),
      })
      const broken = await readNativeJson(
        brokenRes,
        Schema.Array(Schema.Struct({ targetTitle: Schema.String })).pipe(Schema.mutable),
      )
      expect(broken.some((brokenLink) => brokenLink.targetTitle === 'Nonexistent A')).toBe(false)
      expect(broken.some((brokenLink) => brokenLink.targetTitle === 'Nonexistent B')).toBe(false)
    },
  ],
  [
    'backlinks and broken links never cross workspace boundaries',
    async (): Promise<void> => {
      await seedWikiBacklinkFixture()
      const workspaceA = await seedFixture()
      const workspaceB = await seedFixture()

      await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(workspaceA.token, workspaceA.workspace.slug),
          JSON.stringify({ content: 'x', title: 'Shared Title' }),
        ),
      )
      await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(workspaceB.token, workspaceB.workspace.slug),
          JSON.stringify({ content: 'see [[Shared Title]]', title: 'B Source' }),
        ),
      )

      /*
       * Workspace B's link can only resolve against workspace B's own pages, so it's
       * unresolved there (no "Shared Title" page exists in B) — never leaking a match
       * against workspace A's page of the same title.
       */
      const brokenB = await fetchNativeApi('http://localhost/api/wiki/broken-links', {
        headers: authHeaders(workspaceB.token, workspaceB.workspace.slug),
      })
      const brokenLinks = await readNativeJson(brokenB, ApiResults.apiListBrokenWikiLinks)
      expect(brokenLinks.some((brokenLink) => brokenLink.targetTitle === 'Shared Title')).toBe(true)

      const sharedA = await fetchNativeApi('http://localhost/api/wiki/shared-title', {
        headers: authHeaders(workspaceA.token, workspaceA.workspace.slug),
      })
      const target = await readNativeJson(sharedA, IdResponse)
      const backlinksA = await fetchNativeApi(`http://localhost/api/wiki/${target.id}/backlinks`, {
        headers: authHeaders(workspaceA.token, workspaceA.workspace.slug),
      })
      await expect(backlinksA.json()).resolves.toStrictEqual([])
    },
  ],
  [
    'backfill_wiki_links (MCP, owner-only) recomputes links for pre-existing content',
    async (): Promise<void> => {
      await seedWikiBacklinkFixture()
      const owner = await seedFixture({ role: 'owner' })
      /*
       * Seed pages directly at the DB layer, bypassing reindexWikiLinks, to simulate
       * pre-PROJ-485 content that predates the link graph.
       */
      const now = currentEpochSeconds()
      await env.DB.prepare(
        'INSERT INTO wiki_pages (id, workspace_id, slug, title, content, created_by_id, ' +
          'updated_by_id, created_at, updated_at) ' +
          "VALUES ('legacy-target', ?, 'legacy-target', 'Legacy Target', 'x', ?, ?, ?, ?)",
      )
        .bind(owner.workspace.id, owner.user.id, owner.user.id, now, now)
        .run()
      await env.DB.prepare(
        'INSERT INTO wiki_pages (id, workspace_id, slug, title, content, created_by_id, ' +
          'updated_by_id, created_at, updated_at) ' +
          "VALUES ('legacy-source', ?, 'legacy-source', 'Legacy Source', '[[Legacy Target]]', ?, ?, ?, ?)",
      )
        .bind(owner.workspace.id, owner.user.id, owner.user.id, now, now)
        .run()

      const preBacklinks = await fetchNativeApi('http://localhost/api/wiki/legacy-target/backlinks', {
        headers: authHeaders(owner.token, owner.workspace.slug),
      })
      await expect(preBacklinks.json()).resolves.toStrictEqual([])

      const result = await mcpCall<{ content: { text: string }[] }>(
        owner.workspace.id,
        { arguments: {}, name: 'backfill_wiki_links' },
        authHeaders(owner.token, owner.workspace.slug),
      )
      const backfillResult = mcpData(result, Schema.Struct({ pagesProcessed: Schema.Number }))
      expect(backfillResult.pagesProcessed).toBeGreaterThanOrEqual(2)

      const postBacklinks = await fetchNativeApi('http://localhost/api/wiki/legacy-target/backlinks', {
        headers: authHeaders(owner.token, owner.workspace.slug),
      })
      const backlinks = await readNativeJson(postBacklinks, SlugListResponse)
      expect(backlinks.map((backlink) => backlink.slug)).toStrictEqual(['legacy-source'])
    },
  ],
  [
    'backfill_wiki_links is rejected for a non-admin member',
    async (): Promise<void> => {
      await seedWikiBacklinkFixture()
      const member = await seedFixture({ role: 'member' })
      const result = await mcpCall(
        member.workspace.id,
        { arguments: {}, name: 'backfill_wiki_links' },
        authHeaders(member.token, member.workspace.slug),
      )
      expect(isMcpError(result)).toBe(false)
      expect(toolError(result)?.code).toBe('forbidden')
    },
  ],
]

describe('wiki link graph and backlinks (PROJ-485)', () => {
  test.for(linkGraphCases)('%s', async ([, run]) => {
    expect.hasAssertions()
    await run()
  })
})

describe('wiki write atomicity (PROJ-511)', () => {
  test("a slug race during create leaves wiki_links with only the winner's link, never a partial write", async () => {
    const { slug, token } = await seedWorkspaceFixture()
    /* The assertSlugAvailable-then-insert sequence in createWikiPage isn't atomic (services/wiki.ts):
     * two concurrent creates with the same title/slug can both pass the availability
     * check, so one loses to a UNIQUE constraint failure inside the ctx.db.batch() call
     * itself. PROJ-511 batches the page insert, its wiki_fts row, and its wiki_links
     * rows together, so the loser's batch must fail as a whole — never leaving a
     * dangling wiki_links row for a page insert that didn't happen. */
    const [resA, resB] = await Promise.all([
      fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({
          content: 'see [[Race Target Alpha]]',
          title: 'Atomicity Race Page',
        }),
        headers: authHeaders(token, slug),
        method: 'POST',
      }),
      fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'see [[Race Target Beta]]', title: 'Atomicity Race Page' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      }),
    ])
    const statuses = [resA.status, resB.status].toSorted((left, right) => left - right)
    expect(statuses).toStrictEqual([201, 409])

    const brokenRes = await fetchNativeApi('http://localhost/api/wiki/broken-links', {
      headers: authHeaders(token, slug),
    })
    const broken = await readNativeJson(
      brokenRes,
      Schema.Array(Schema.Struct({ targetTitle: Schema.String })).pipe(Schema.mutable),
    )
    expect(broken).toHaveLength(1)
    expect(['Race Target Alpha', 'Race Target Beta']).toContain(broken[0].targetTitle)
  })

  test("a failed rename (slug conflict) leaves the page's content, wiki_links, and wiki_fts untouched", async () => {
    const { slug, token } = await seedWorkspaceFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'how to page', title: 'Atomic Runbook' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'x', title: 'Atomic Existing' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const sourceRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'see [[Atomic Runbook]]', title: 'Atomic Source' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const source = await readNativeJson(sourceRes, SlugResponse)

    await resetRateLimits()
    const updateRes = await fetchNativeApi(`http://localhost/api/wiki/${source.slug}`, {
      body: JSON.stringify({ content: 'no longer links anywhere', slug: 'atomic-existing' }),
      headers: authHeaders(token, slug),
      method: 'PUT',
    })
    expect(updateRes.status).toBe(409)

    await resetRateLimits()
    const pageRes = await fetchNativeApi(`http://localhost/api/wiki/${source.slug}`, {
      headers: authHeaders(token, slug),
    })
    await expect(pageRes.json()).resolves.toStrictEqual(expect.objectContaining({ content: 'see [[Atomic Runbook]]' }))

    await resetRateLimits()
    const backlinksRes = await fetchNativeApi('http://localhost/api/wiki/atomic-runbook/backlinks', {
      headers: authHeaders(token, slug),
    })
    const backlinks = await readNativeJson(backlinksRes, SlugListResponse)
    expect(backlinks.map((backlink) => backlink.slug)).toStrictEqual(['atomic-source'])

    await resetRateLimits()
    const searchRes = await fetchNativeApi('http://localhost/api/wiki/search?q=links+anywhere', {
      headers: authHeaders(token, slug),
    })
    await expect(searchRes.json()).resolves.toStrictEqual([])
  })
})
