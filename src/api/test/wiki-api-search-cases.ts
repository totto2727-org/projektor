import { Schema, Iterable } from 'effect'
import { expect, assert } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { runIndexedInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import {
  readNativeJson,
  TitleListResponse,
  IdListResponse,
  IdResponse,
  SlugResponse,
  IdAndSlugResponse,
} from './response-json.ts'
import { seedWikiApiFixture } from './wiki-fixture.ts'

const emptyLength = 0

const expectedMatches = 1
const snippetPaddingRepeats = 20
const rankedPages = 2
const paginationFixtureSize = 3
const pageSize = 2
const cutoffOffsetSeconds = 1000

export const searchByKeyword = async (): Promise<void> => {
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
  expect(results).toHaveLength(expectedMatches)
  expect(results[0].title).toBe('Deployment Guide')
}

export const exposeAbsentFreshness = async (): Promise<void> => {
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
  const item = Schema.Struct({ freshness: Schema.optional(Schema.Unknown) })
  const results = await readNativeJson(res, Schema.Array(item).pipe(Schema.mutable))
  expect(results).not.toHaveLength(emptyLength)
  Iterable.forEach(results, (result) => {
    expect(result).not.toHaveProperty('freshness')
  })
}

export const validateSearchStatus = async (): Promise<void> => {
  const { slug, token } = await seedWikiApiFixture()
  await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: 'wrangler', title: 'Noop Filter Page' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  const okRes = await fetchNativeApi('http://localhost/api/wiki/search?q=wrangler&type=guide', {
    headers: authHeaders(token, slug),
  })
  expect(okRes.status).toBe(HTTP_OK)
  const badStatusRes = await fetchNativeApi('http://localhost/api/wiki/search?q=wrangler&status=fresh', {
    headers: authHeaders(token, slug),
  })
  expect(badStatusRes.status).toBe(HTTP_BAD_REQUEST)
}

export const searchWithoutQuery = async (): Promise<void> => {
  const { slug, token } = await seedWikiApiFixture()
  await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: 'content', title: 'Some Page' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  const res = await fetchNativeApi('http://localhost/api/wiki/search', {
    headers: authHeaders(token, slug),
  })
  expect(res.status).toBe(HTTP_OK)
  await expect(res.json()).resolves.toStrictEqual([])
}

export const highlightSnippet = async (): Promise<void> => {
  const { slug, token } = await seedWikiApiFixture()
  const filler = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod '.repeat(snippetPaddingRepeats)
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
  expect(results).toHaveLength(expectedMatches)
  /*
   * The match is buried deep in a long page; a static first-250-chars excerpt
   * would never contain it, but a match-anchored snippet does.
   */
  expect(results[0].excerpt).toContain('needle')
  expect(results[0].excerpt).toContain('**')
}

export const rankTitleMatches = async (): Promise<void> => {
  const { slug, token } = await seedWikiApiFixture()
  const filler = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod '.repeat(snippetPaddingRepeats)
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
  expect(results).toHaveLength(rankedPages)
  expect(results[0].title).toBe('Zylophone Guide')
}

export const paginateSearch = async (): Promise<void> => {
  const { slug, token } = await seedWikiApiFixture()
  await runIndexedInOrder(paginationFixtureSize, async (index): Promise<void> => {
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
  expect(page1Results).toHaveLength(pageSize)

  const page2 = await fetchNativeApi('http://localhost/api/wiki/search?q=shared-search-term&limit=2&offset=2', {
    headers: authHeaders(token, slug),
  })
  const page2Results = await readNativeJson(page2, IdListResponse)
  expect(page2Results).toHaveLength(expectedMatches)
  expect(page2Results.map((resultPage) => resultPage.id)).not.toContain(page1Results[0].id)
  expect(page2Results.map((resultPage) => resultPage.id)).not.toContain(page1Results[1].id)
}

export const stabilizeTiedRanks = async (): Promise<void> => {
  /*
   * All three pages below match equally (same term, same content shape), so bm25()
   * alone ties -- pagination must fall back to a stable tiebreaker (page id) rather
   * than duplicating or dropping rows across pages. Distinct titles avoid PROJ-483
   * slug-collision 409s; the rate_limit reset avoids tripping the 5-req/window cap
   * (RATE_LIMIT_API_MAX) across the create + fetch calls below.
   */
  expect.hasAssertions()
  const { slug, token } = await seedWikiApiFixture()
  await runIndexedInOrder(paginationFixtureSize, async (index): Promise<void> => {
    const createRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: 'tie-rank-search-term',
        title: `Tie Rank Page ${index}`,
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(createRes.status).toBe(HTTP_CREATED)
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
  expect(allIds).toHaveLength(paginationFixtureSize)
}

export const filterUpdatedSince = async (): Promise<void> => {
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
  const cutoff = pageRow.updated_at + cutoffOffsetSeconds

  const res = await fetchNativeApi(`http://localhost/api/wiki/search?q=freshness-cutoff-term&updatedSince=${cutoff}`, {
    headers: authHeaders(token, slug),
  })
  await expect(res.json()).resolves.toStrictEqual([])

  const resAll = await fetchNativeApi('http://localhost/api/wiki/search?q=freshness-cutoff-term', {
    headers: authHeaders(token, slug),
  })
  const allResults = await readNativeJson(resAll, IdListResponse)
  expect(allResults).toHaveLength(expectedMatches)
}

export const isolateWorkspaceSearch = async (): Promise<void> => {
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
  expect(results).toHaveLength(expectedMatches)
  expect(results[0].title).toBe('This Workspace Page')
}

export const indexCreatedPage = async (): Promise<void> => {
  const { slug, token } = await seedWikiApiFixture()
  await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: 'sync-create-term', title: 'Sync Create Page' }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  const res = await fetchNativeApi('http://localhost/api/wiki/search?q=sync-create-term', {
    headers: authHeaders(token, slug),
  })
  await expect(res.json()).resolves.toHaveLength(expectedMatches)
}

export const reindexUpdatedContent = async (): Promise<void> => {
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
  await expect(newRes.json()).resolves.toHaveLength(expectedMatches)
}

export const unindexDeletedPage = async (): Promise<void> => {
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
}

export const unindexCascadedPages = async (): Promise<void> => {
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
}
