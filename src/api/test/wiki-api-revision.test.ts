import { Schema, Predicate } from 'effect'
import { describe, test, expect, assert } from 'vite-plus/test'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture, toolError } from './helpers.ts'
import type { JsonRpcError, JsonRpcResult } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { readNativeJson, IdListResponse, SlugResponse } from './response-json.ts'
import {
  seedWorkspaceFixture,
  mcpData,
  mcpCall,
  resetRateLimitAndMcpCall,
  resetRateLimitAndFetch,
  isMcpError,
} from './wiki-api-fixture.ts'
import type { WikiWorkspaceFixture } from './wiki-api-fixture.ts'

/*
 * PROJ-509: list_wiki_revisions/get_wiki_revision/delete_wiki_page resolve via
 * id-or-slug + redirect fallback, matching get_wiki_page/update_wiki_page/
 * get_wiki_backlinks — a renamed page's old slug must keep working for every entry
 * point, not just get_wiki_page (PROJ-484's optimistic-locking workflow fetches
 * baseRevisionId via list_wiki_revisions using whatever reference the caller holds).
 */
const RevisionSummary = Schema.Union([Schema.String, Schema.Null])

describe('wiki revisions/delete resolve by old slug after rename (PROJ-509)', () => {
  test('covers REST: GET /:slug/revisions resolves via an old (pre-rename) slug', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    const createRes = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'v1', title: 'Runbook' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(createRes.status).toBe(201)

    const editRes = await fetchNativeApi('http://localhost/api/wiki/runbook', {
      body: JSON.stringify({ content: 'v2' }),
      headers: authHeaders(token, slug),
      method: 'PUT',
    })
    expect(editRes.status).toBe(200)

    const renameRes = await fetchNativeApi('http://localhost/api/wiki/runbook', {
      body: JSON.stringify({ slug: 'operations-runbook' }),
      headers: authHeaders(token, slug),
      method: 'PUT',
    })
    expect(renameRes.status).toBe(200)
    await resetRateLimits()

    /*
     * "runbook" is now only a redirect — the old slug must still resolve here, same
     * as GET /:slug (getWikiPage).
     */
    const revRes = await fetchNativeApi('http://localhost/api/wiki/runbook/revisions', {
      headers: authHeaders(token, slug),
    })
    expect(revRes.status).toBe(200)
    const revisions = await readNativeJson(
      revRes,
      Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })).pipe(Schema.mutable),
    )
    expect(revisions.map((revision) => revision.title)).toStrictEqual(['Runbook'])
  })

  test('covers REST: GET /:slug/revisions/:revisionId resolves via an old (pre-rename) slug', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'v1', title: 'Playbook' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/wiki/playbook', {
      body: JSON.stringify({ content: 'v2' }),
      headers: authHeaders(token, slug),
      method: 'PUT',
    })
    const revRes = await fetchNativeApi('http://localhost/api/wiki/playbook/revisions', {
      headers: authHeaders(token, slug),
    })
    const [revision] = await readNativeJson(revRes, IdListResponse)

    await fetchNativeApi('http://localhost/api/wiki/playbook', {
      body: JSON.stringify({ slug: 'team-playbook' }),
      headers: authHeaders(token, slug),
      method: 'PUT',
    })
    await resetRateLimits()

    const detailRes = await fetchNativeApi(`http://localhost/api/wiki/playbook/revisions/${revision.id}`, {
      headers: authHeaders(token, slug),
    })
    expect(detailRes.status).toBe(200)
    const detail = await readNativeJson(detailRes, Schema.Struct({ content: Schema.String, id: Schema.String }))
    expect(detail.id).toBe(revision.id)
    expect(detail.content).toBe('v1')
  })

  test('covers MCP: list_wiki_revisions and get_wiki_revision resolve via an old (pre-rename) slug', async () => {
    const { slug, token, workspaceId } = await seedWorkspaceFixture()
    const created = mcpData(
      await mcpCall(
        workspaceId,
        { arguments: { content: 'v1', title: 'Charter' }, name: 'create_wiki_page' },
        authHeaders(token, slug),
      ),
      SlugResponse,
    )
    await mcpCall(
      workspaceId,
      {
        arguments: fieldsInOrder([
          ['slug', created.slug],
          ['content', 'v2'],
        ]),
        name: 'update_wiki_page',
      },
      authHeaders(token, slug),
    )
    await resetRateLimits()
    await mcpCall(
      workspaceId,
      {
        arguments: fieldsInOrder([
          ['slug', created.slug],
          ['newSlug', 'team-charter'],
        ]),
        name: 'update_wiki_page',
      },
      authHeaders(token, slug),
    )
    await resetRateLimits()

    const revisions = mcpData(
      await mcpCall(
        workspaceId,
        { arguments: { slug: created.slug }, name: 'list_wiki_revisions' },
        authHeaders(token, slug),
      ),
      Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })).pipe(Schema.mutable),
    )
    expect(revisions).toHaveLength(1)
    expect(revisions[0].title).toBe('Charter')

    const revision = mcpData(
      await mcpCall(
        workspaceId,
        {
          arguments: fieldsInOrder([
            ['slug', created.slug],
            ['revisionId', revisions[0].id],
          ]),
          name: 'get_wiki_revision',
        },
        authHeaders(token, slug),
      ),
      Schema.Struct({ content: Schema.String, id: Schema.String }),
    )
    expect(revision.content).toBe('v1')
  })

  test('covers REST: DELETE /:slug resolves via an old (pre-rename) slug', async () => {
    await seedWorkspaceFixture()
    // Deleting a workspace-level page requires admin/owner (services/wiki.ts).
    const owner = await seedFixture({ role: 'owner' })
    await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(owner.token, owner.workspace.slug),
        JSON.stringify({ content: 'v1', title: 'Draft Notes' }),
      ),
    )
    await fetchNativeApi(
      'http://localhost/api/wiki/draft-notes',
      requestOptionsWithBody(
        'PUT',
        authHeaders(owner.token, owner.workspace.slug),
        JSON.stringify({ slug: 'archived-notes' }),
      ),
    )
    await resetRateLimits()

    /*
     * "draft-notes" is now only a redirect — deleting by the old slug should resolve
     * to the same (renamed) page rather than 404ing.
     */
    const deleteRes = await fetchNativeApi('http://localhost/api/wiki/draft-notes', {
      headers: authHeaders(owner.token, owner.workspace.slug),
      method: 'DELETE',
    })
    expect(deleteRes.status).toBe(200)
    const body = await readNativeJson(deleteRes, Schema.Struct({ deletedCount: Schema.Number, ok: Schema.Boolean }))
    expect(body.ok).toBe(true)
    expect(body.deletedCount).toBe(1)

    const getRes = await fetchNativeApi('http://localhost/api/wiki/archived-notes', {
      headers: authHeaders(owner.token, owner.workspace.slug),
    })
    expect(getRes.status).toBe(404)
  })
})

// PROJ-484: optimistic locking (baseRevisionId + conflict diff) on wiki writes
const seedOptimisticLockFixture = async function seedOptimisticLockFixture(): Promise<
  WikiWorkspaceFixture & {
    getRevisions: (
      pageSlug: string,
    ) => Promise<{ id: string; title: string; summary: string | null; created_at: number }[]>
    mcp: <T>(name: string, args: unknown) => Promise<JsonRpcError | JsonRpcResult<T>>
  }
> {
  const { token, slug, workspaceId }: WikiWorkspaceFixture = await seedWorkspaceFixture()

  const mcp = async function mcp<T>(name: string, args: unknown): Promise<JsonRpcError | JsonRpcResult<T>> {
    return resetRateLimitAndMcpCall<T>({ workspaceId, token, slug }, { arguments: args, name })
  }

  const getRevisions = async function getRevisions(
    pageSlug: string,
  ): Promise<{ id: string; title: string; summary: string | null; created_at: number }[]> {
    const res = await resetRateLimitAndFetch(`http://localhost/api/wiki/${pageSlug}/revisions`, {
      headers: authHeaders(token, slug),
    })
    const resShape = Schema.Array(
      Schema.Struct({
        created_at: Schema.Number,
        id: Schema.String,
        summary: RevisionSummary,
        title: Schema.String,
      }),
    ).pipe(Schema.mutable)
    return readNativeJson(res, resShape)
  }
  return { getRevisions, mcp, slug, token, workspaceId }
}

describe('wiki optimistic locking (PROJ-484)', () => {
  /*
   * The test env's RATE_LIMIT_API_MAX is 5 req/window (vite.config.ts), and these
   * tests each fire more than that against one token — reset the counter before every
   * request (same escape hatch as PROJ-238's nesting-depth test above).
   */
  test('covers REST: update with no baseRevisionId still succeeds (transitional last-write-wins)', async () => {
    const { slug, token } = await seedOptimisticLockFixture()
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ content: 'v1', title: 'Transitional' }),
      ),
    )

    const res = await resetRateLimitAndFetch(
      'http://localhost/api/wiki/transitional',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v2' })),
    )
    expect(res.status).toBe(200)

    const pageRes = await resetRateLimitAndFetch('http://localhost/api/wiki/transitional', {
      headers: authHeaders(token, slug),
    })
    await expect(readNativeJson(pageRes, Schema.Struct({ content: Schema.String }))).resolves.toHaveProperty(
      'content',
      'v2',
    )
  })

  test('covers REST: update succeeds when baseRevisionId matches the current latest revision', async () => {
    const { getRevisions, slug, token } = await seedOptimisticLockFixture()
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody('POST', authHeaders(token, slug), JSON.stringify({ content: 'v1', title: 'Locked Doc' })),
    )
    // First edit (no base yet) creates the first revision, capturing "v1".
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki/locked-doc',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v2' })),
    )
    const [latest] = await getRevisions('locked-doc')

    const res = await resetRateLimitAndFetch(
      'http://localhost/api/wiki/locked-doc',
      requestOptionsWithBody(
        'PUT',
        authHeaders(token, slug),
        JSON.stringify({ content: 'v3', baseRevisionId: latest.id }),
      ),
    )
    expect(res.status).toBe(200)

    const pageRes = await resetRateLimitAndFetch('http://localhost/api/wiki/locked-doc', {
      headers: authHeaders(token, slug),
    })
    await expect(readNativeJson(pageRes, Schema.Struct({ content: Schema.String }))).resolves.toHaveProperty(
      'content',
      'v3',
    )
  })

  test('covers REST: update is rejected with a structured conflict when baseRevisionId is stale', async () => {
    const { getRevisions, slug, token } = await seedOptimisticLockFixture()
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ content: 'v1', title: 'Contested Doc' }),
      ),
    )
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki/contested-doc',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v2' })),
    )
    const [staleRevision] = await getRevisions('contested-doc')

    // Someone else edits again, advancing the latest revision past staleRevision.
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki/contested-doc',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v3' })),
    )
    const [currentLatest] = await getRevisions('contested-doc')
    expect(currentLatest.id).not.toBe(staleRevision.id)

    const res = await resetRateLimitAndFetch(
      'http://localhost/api/wiki/contested-doc',
      requestOptionsWithBody(
        'PUT',
        authHeaders(token, slug),
        JSON.stringify({ content: 'v4 (stale attempt)', baseRevisionId: staleRevision.id }),
      ),
    )
    expect(res.status).toBe(409)
    const body = await readNativeJson(
      res,
      Schema.Struct({ currentRevisionId: Schema.String, diff: Schema.String, error: Schema.String }),
    )
    expect({ currentRevisionId: body.currentRevisionId, hasDiff: Predicate.isString(body.diff) }).toStrictEqual({
      currentRevisionId: currentLatest.id,
      hasDiff: true,
    })
    /* The staleRevision value snapshots the pre-edit content of the FIRST edit ("v1"), i.e. the
     * content the caller actually had once that edit landed is the NEXT revision's
     * snapshot ("v2"). The diff base is therefore "v2", not staleRevision's own "v1". */
    expect(body.diff).toMatch(/v2[\s\S]*v3|v3[\s\S]*v2/u)

    // The stale write never applied.
    const pageRes = await resetRateLimitAndFetch('http://localhost/api/wiki/contested-doc', {
      headers: authHeaders(token, slug),
    })
    await expect(readNativeJson(pageRes, Schema.Struct({ content: Schema.String }))).resolves.toHaveProperty(
      'content',
      'v3',
    )
  })

  test('covers REST: revision rows get a title snapshot', async () => {
    const { getRevisions, slug, token } = await seedOptimisticLockFixture()
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ content: 'v1', title: 'Snapshot Title' }),
      ),
    )
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki/snapshot-title',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v2' })),
    )

    const [revision] = await getRevisions('snapshot-title')
    expect(revision.title).toBe('Snapshot Title')
  })

  test('covers REST: summary is stored and returned when provided', async () => {
    const { getRevisions, slug, token } = await seedOptimisticLockFixture()
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ content: 'v1', title: 'Summarized Doc' }),
      ),
    )
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki/summarized-doc',
      requestOptionsWithBody(
        'PUT',
        authHeaders(token, slug),
        JSON.stringify({ content: 'v2', summary: 'Fixed a typo' }),
      ),
    )

    const [revision] = await getRevisions('summarized-doc')
    expect(revision.summary).toBe('Fixed a typo')
  })

  test("covers REST: update is rejected with a validation error when baseRevisionId doesn't belong to the page", async () => {
    const { slug, token } = await seedOptimisticLockFixture()
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ content: 'v1', title: 'Garbage Base Doc' }),
      ),
    )
    const unknownRevisionId = await runTestEffect(fixtureUuid)
    const res = await resetRateLimitAndFetch(
      'http://localhost/api/wiki/garbage-base-doc',
      requestOptionsWithBody(
        'PUT',
        authHeaders(token, slug),
        JSON.stringify({ content: 'v2', baseRevisionId: unknownRevisionId }),
      ),
    )
    expect(res.status).toBe(400)
  })

  test('covers MCP: update_wiki_page — matching baseRevisionId succeeds, stale is rejected with a conflict', async () => {
    const { mcp } = await seedOptimisticLockFixture()
    const created = mcpData(await mcp('create_wiki_page', { title: 'MCP Locked Doc', content: 'v1' }), SlugResponse)

    await mcp('update_wiki_page', { slug: created.slug, content: 'v2' })
    const revisionsAfterFirstEdit = mcpData(await mcp('list_wiki_revisions', { slug: created.slug }), IdListResponse)
    const [staleRevision] = revisionsAfterFirstEdit

    // Matching baseRevisionId succeeds.
    const okResult = await mcp('update_wiki_page', {
      slug: created.slug,
      content: 'v3',
      baseRevisionId: staleRevision.id,
      summary: 'v3 edit',
    })
    expect(isMcpError(okResult)).toBe(false)

    const revisionsAfterSecondEdit = mcpData(
      await mcp('list_wiki_revisions', { slug: created.slug }),
      Schema.Array(Schema.Struct({ id: Schema.String, summary: RevisionSummary })).pipe(Schema.mutable),
    )
    const [currentLatest] = revisionsAfterSecondEdit
    expect(currentLatest.id).not.toBe(staleRevision.id)
    expect(currentLatest.summary).toBe('v3 edit')

    // Stale baseRevisionId is rejected with a structured conflict.
    const conflictResult = await mcp('update_wiki_page', {
      slug: created.slug,
      content: 'v4 (stale attempt)',
      baseRevisionId: staleRevision.id,
    })
    const conflictErr = toolError(conflictResult)
    // The stale revision contains v1. The caller edited v2, so compare the caller's v2 with the latest v3.
    assert.exists(conflictErr)
    const { details } = conflictErr
    assert.exists(details)
    expect({
      protocolError: isMcpError(conflictResult),
      code: conflictErr.code,
      currentRevisionId: details.currentRevisionId,
    }).toStrictEqual({
      protocolError: false,
      code: 'conflict',
      currentRevisionId: currentLatest.id,
    })
    expect(details.diff).toMatch(/v2[\s\S]*v3|v3[\s\S]*v2/u)
  })
})

/*
 * PROJ-492 (R10): revision diff endpoint + restore-via-update_wiki_page. Restore is
 * deliberately NOT a dedicated endpoint — it's a client-side convenience that reads an
 * old revision's content and re-submits it through update_wiki_page/PUT with a
 * baseRevisionId, so it gets normal optimistic-locking/frontmatter/FTS/link-reindex
 * treatment for free (see PR description for the design rationale).
 */
const seedRevisionDiffFixture = async function seedRevisionDiffFixture(): Promise<
  WikiWorkspaceFixture & {
    getRevisions: (pageSlug: string) => Promise<{ id: string; created_at: number }[]>
    mcp: <T>(name: string, args: unknown) => Promise<JsonRpcError | JsonRpcResult<T>>
  }
> {
  const { token, slug, workspaceId }: WikiWorkspaceFixture = await seedWorkspaceFixture()

  const mcp = async function mcp<T>(name: string, args: unknown): Promise<JsonRpcError | JsonRpcResult<T>> {
    return resetRateLimitAndMcpCall<T>({ workspaceId, token, slug }, { arguments: args, name })
  }

  const getRevisions = async function getRevisions(pageSlug: string): Promise<{ id: string; created_at: number }[]> {
    const res = await resetRateLimitAndFetch(`http://localhost/api/wiki/${pageSlug}/revisions`, {
      headers: authHeaders(token, slug),
    })
    return readNativeJson(
      res,
      Schema.Array(Schema.Struct({ created_at: Schema.Number, id: Schema.String })).pipe(Schema.mutable),
    )
  }
  return { getRevisions, mcp, slug, token, workspaceId }
}

describe('wiki revision diff (PROJ-492)', () => {
  test('covers REST: diff against current defaults when `against` is omitted', async () => {
    const { getRevisions, slug, token } = await seedRevisionDiffFixture()
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ content: 'line one\nline two', title: 'Diffable Doc' }),
      ),
    )
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki/diffable-doc',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'line one\nline THREE' })),
    )
    const [latest] = await getRevisions('diffable-doc')

    const res = await resetRateLimitAndFetch(`http://localhost/api/wiki/diffable-doc/revisions/${latest.id}/diff`, {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(200)
    const body = await readNativeJson(
      res,
      Schema.Struct({ diff: Schema.String, from: Schema.String, to: Schema.String }),
    )
    expect(body.from).toBe(latest.id)
    expect(body.to).toBe('current')
    expect(body.diff).toContain('-line two')
    expect(body.diff).toContain('+line THREE')
  })

  test('covers REST: diff between two explicit revisions', async () => {
    const { getRevisions, slug, token } = await seedRevisionDiffFixture()
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ content: 'v1', title: 'Multi Rev Doc' }),
      ),
    )
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki/multi-rev-doc',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v2' })),
    )
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki/multi-rev-doc',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v3' })),
    )
    const [v2Revision, v1Revision] = await getRevisions('multi-rev-doc')

    const res = await resetRateLimitAndFetch(
      `http://localhost/api/wiki/multi-rev-doc/revisions/${v1Revision.id}/diff?against=${v2Revision.id}`,
      { headers: authHeaders(token, slug) },
    )
    expect(res.status).toBe(200)
    const body = await readNativeJson(res, Schema.Struct({ diff: Schema.String }))
    expect(body.diff).toContain('-v1')
    expect(body.diff).toContain('+v2')
  })

  test('covers REST: identical revisions diff to an empty string', async () => {
    const { getRevisions, slug, token } = await seedRevisionDiffFixture()
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ content: 'same', title: 'Unchanged Doc' }),
      ),
    )
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki/unchanged-doc',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'same' })),
    )
    const [latest] = await getRevisions('unchanged-doc')

    const res = await resetRateLimitAndFetch(
      `http://localhost/api/wiki/unchanged-doc/revisions/${latest.id}/diff?against=current`,
      {
        headers: authHeaders(token, slug),
      },
    )
    expect(res.status).toBe(200)
    await expect(readNativeJson(res, Schema.Struct({ diff: Schema.String }))).resolves.toHaveProperty('diff', '')
  })

  test('covers REST: an unknown `against` revision id 404s', async () => {
    const { getRevisions, slug, token } = await seedRevisionDiffFixture()
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ content: 'v1', title: 'Unknown Against Doc' }),
      ),
    )
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki/unknown-against-doc',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v2' })),
    )
    const [latest] = await getRevisions('unknown-against-doc')

    const res = await resetRateLimitAndFetch(
      `http://localhost/api/wiki/unknown-against-doc/revisions/${latest.id}/diff?against=${await runTestEffect(fixtureUuid)}`,
      { headers: authHeaders(token, slug) },
    )
    expect(res.status).toBe(404)
  })

  test('covers REST: an unknown revisionId 404s', async () => {
    const { slug, token } = await seedRevisionDiffFixture()
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ content: 'v1', title: 'No Such Revision Doc' }),
      ),
    )

    const res = await resetRateLimitAndFetch(
      `http://localhost/api/wiki/no-such-revision-doc/revisions/${await runTestEffect(fixtureUuid)}/diff`,
      {
        headers: authHeaders(token, slug),
      },
    )
    expect(res.status).toBe(404)
  })

  test('covers MCP: get_wiki_revision_diff parity with REST', async () => {
    const { mcp } = await seedRevisionDiffFixture()
    const created = mcpData(
      await mcp(
        'create_wiki_page',
        fieldsInOrder([
          ['title', 'MCP Diff Doc'],
          ['content', 'alpha'],
        ]),
      ),
      SlugResponse,
    )
    await mcp(
      'update_wiki_page',
      fieldsInOrder([
        ['slug', created.slug],
        ['content', 'beta'],
      ]),
    )
    const [latest] = mcpData(await mcp('list_wiki_revisions', { slug: created.slug }), IdListResponse)

    const result = mcpData(
      await mcp(
        'get_wiki_revision_diff',
        fieldsInOrder([
          ['slug', created.slug],
          ['revisionId', latest.id],
        ]),
      ),
      Schema.Struct({ diff: Schema.String, from: Schema.String, to: Schema.String }),
    )
    expect(result.to).toBe('current')
    expect(result.diff).toContain('-alpha')
    expect(result.diff).toContain('+beta')
  })

  test('restore is a plain update_wiki_page call with old content — new revision, never rewrites history', async () => {
    const { getRevisions, slug, token } = await seedRevisionDiffFixture()
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ content: 'original content', title: 'Restorable Doc' }),
      ),
    )
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki/restorable-doc',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'mistaken edit' })),
    )
    const [latest] = await getRevisions('restorable-doc')

    // Fetch the old revision's content (what the restore UI does) and resubmit it.
    const revRes = await resetRateLimitAndFetch(`http://localhost/api/wiki/restorable-doc/revisions/${latest.id}`, {
      headers: authHeaders(token, slug),
    })
    const oldRevision = await readNativeJson(revRes, Schema.Struct({ content: Schema.String }))
    expect(oldRevision.content).toBe('original content')

    const restoreRes = await resetRateLimitAndFetch(
      'http://localhost/api/wiki/restorable-doc',
      requestOptionsWithBody(
        'PUT',
        authHeaders(token, slug),
        JSON.stringify({
          content: oldRevision.content,
          baseRevisionId: latest.id,
          summary: `Restored from revision ${latest.id}`,
        }),
      ),
    )
    expect(restoreRes.status).toBe(200)

    const pageRes = await resetRateLimitAndFetch('http://localhost/api/wiki/restorable-doc', {
      headers: authHeaders(token, slug),
    })
    await expect(readNativeJson(pageRes, Schema.Struct({ content: Schema.String }))).resolves.toHaveProperty(
      'content',
      'original content',
    )

    /*
     * Restoring created a NEW (third) revision snapshotting the pre-restore "mistaken
     * edit" content — it never rewrote or deleted the original "original content"
     * revision, which is still present in history.
     */
    const revisions = await getRevisions('restorable-doc')
    const [restored, ...previous] = revisions
    expect(restored.id).not.toBe(latest.id)
    expect(previous.map((revision) => revision.id)).toStrictEqual([latest.id])
  })

  test('restore with a baseRevisionId stale from open history is a 409, not a silent overwrite', async () => {
    const { getRevisions, slug, token } = await seedRevisionDiffFixture()
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ content: 'original content', title: 'Raced Restore Doc' }),
      ),
    )
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki/raced-restore-doc',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'mistaken edit' })),
    )
    // What the restore UI froze when the history panel loaded.
    const [staleLatest] = await getRevisions('raced-restore-doc')

    // Someone else saves before the user clicks Restore.
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki/raced-restore-doc',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: "a colleague's edit" })),
    )

    const restoreRes = await resetRateLimitAndFetch(
      'http://localhost/api/wiki/raced-restore-doc',
      requestOptionsWithBody(
        'PUT',
        authHeaders(token, slug),
        JSON.stringify({
          content: 'original content',
          baseRevisionId: staleLatest.id,
          summary: 'Restored from an old revision',
        }),
      ),
    )
    expect(restoreRes.status).toBe(409)
    const conflict = await readNativeJson(
      restoreRes,
      Schema.Struct({ currentRevisionId: Schema.String, diff: Schema.String }),
    )
    expect(conflict.currentRevisionId).not.toBe(staleLatest.id)

    // The colleague's edit survives untouched and no restore revision was written.
    const pageRes = await resetRateLimitAndFetch('http://localhost/api/wiki/raced-restore-doc', {
      headers: authHeaders(token, slug),
    })
    await expect(readNativeJson(pageRes, Schema.Struct({ content: Schema.String }))).resolves.toHaveProperty(
      'content',
      "a colleague's edit",
    )
    await expect(getRevisions('raced-restore-doc')).resolves.toHaveLength(2)
  })

  test('restoring a revision whose frontmatter no longer validates fails cleanly — 400, no partial write', async () => {
    const { getRevisions, slug, token } = await seedRevisionDiffFixture()
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ content: 'first body', title: 'Legacy Frontmatter Doc' }),
      ),
    )
    await resetRateLimitAndFetch(
      'http://localhost/api/wiki/legacy-frontmatter-doc',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'second body' })),
    )
    const [latest] = await getRevisions('legacy-frontmatter-doc')

    /*
     * Simulate a snapshot taken before R6's frontmatter validation existed, carrying a
     * `status` value outside today's closed enum. Written straight to the revision row
     * because the API (correctly) refuses to create such content in the first place.
     */
    await env.DB.prepare('UPDATE wiki_revisions SET content = ? WHERE id = ?')
      .bind('---\nstatus: archived\n---\n\nlegacy body', latest.id)
      .run()

    const revRes = await resetRateLimitAndFetch(
      `http://localhost/api/wiki/legacy-frontmatter-doc/revisions/${latest.id}`,
      {
        headers: authHeaders(token, slug),
      },
    )
    const oldRevision = await readNativeJson(revRes, Schema.Struct({ content: Schema.String }))

    const restoreRes = await resetRateLimitAndFetch(
      'http://localhost/api/wiki/legacy-frontmatter-doc',
      requestOptionsWithBody(
        'PUT',
        authHeaders(token, slug),
        JSON.stringify({
          content: oldRevision.content,
          baseRevisionId: latest.id,
          summary: 'Restored from a legacy revision',
        }),
      ),
    )
    expect(restoreRes.status).toBe(400)

    // The live page is untouched and no half-written revision was left behind.
    const pageRes = await resetRateLimitAndFetch('http://localhost/api/wiki/legacy-frontmatter-doc', {
      headers: authHeaders(token, slug),
    })
    await expect(readNativeJson(pageRes, Schema.Struct({ content: Schema.String }))).resolves.toHaveProperty(
      'content',
      'second body',
    )
    await expect(getRevisions('legacy-frontmatter-doc')).resolves.toHaveLength(1)
  })
})
