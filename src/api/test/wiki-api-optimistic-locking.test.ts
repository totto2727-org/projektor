import { expect, assert, describe, test } from '@effect/vitest'
import { Schema, Predicate } from 'effect'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { authHeaders, toolError } from './helpers.ts'
import type { JsonRpcError, JsonRpcResult } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson, SlugResponse, IdListResponse } from './response-json.ts'
import type { WikiCase, WikiWorkspaceFixture } from './wiki-api-fixture.ts'
import {
  seedWorkspaceFixture,
  resetRateLimitAndMcpCall,
  resetRateLimitAndFetch,
  mcpData,
  isMcpError,
} from './wiki-api-fixture.ts'

/*
 * PROJ-509: list_wiki_revisions/get_wiki_revision/delete_wiki_page resolve via
 * id-or-slug + redirect fallback, matching get_wiki_page/update_wiki_page/
 * get_wiki_backlinks — a renamed page's old slug must keep working for every entry
 * point, not just get_wiki_page (PROJ-484's optimistic-locking workflow fetches
 * baseRevisionId via list_wiki_revisions using whatever reference the caller holds).
 */
const RevisionSummary = Schema.optional(Schema.String)

// PROJ-484: optimistic locking (baseRevisionId + conflict diff) on wiki writes
const seedOptimisticLockFixture = async function seedOptimisticLockFixture(): Promise<
  WikiWorkspaceFixture & {
    getRevisions: (pageSlug: string) => Promise<{ id: string; title: string; summary?: string; created_at: number }[]>
    mcp: <T>(name: string, args: unknown) => Promise<JsonRpcError | JsonRpcResult<T>>
  }
> {
  const { token, slug, workspaceId }: WikiWorkspaceFixture = await seedWorkspaceFixture()

  const mcp = async function mcp<T>(name: string, args: unknown): Promise<JsonRpcError | JsonRpcResult<T>> {
    return resetRateLimitAndMcpCall<T>({ workspaceId, token, slug }, { arguments: args, name })
  }

  const getRevisions = async function getRevisions(
    pageSlug: string,
  ): Promise<{ id: string; title: string; summary?: string; created_at: number }[]> {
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

const optimisticUpdatesCases: WikiCase[] = [
  /*
   * The test env's RATE_LIMIT_API_MAX is 5 req/window (vite.config.ts), and these
   * tests each fire more than that against one token — reset the counter before every
   * request (same escape hatch as PROJ-238's nesting-depth test above).
   */
  [
    'covers REST: update with no baseRevisionId still succeeds (transitional last-write-wins)',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: update succeeds when baseRevisionId matches the current latest revision',
    async (): Promise<void> => {
      const { getRevisions, slug, token } = await seedOptimisticLockFixture()
      await resetRateLimitAndFetch(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(token, slug),
          JSON.stringify({ content: 'v1', title: 'Locked Doc' }),
        ),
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
          JSON.stringify({ content: 'v3', baseRevision: { kind: 'matches', revisionId: latest.id } }),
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
    },
  ],
  [
    'covers REST: update is rejected with a structured conflict when baseRevisionId is stale',
    async (): Promise<void> => {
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
          JSON.stringify({
            content: 'v4 (stale attempt)',
            baseRevision: { kind: 'matches', revisionId: staleRevision.id },
          }),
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
    },
  ],
  [
    'covers REST: revision rows get a title snapshot',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: summary is stored and returned when provided',
    async (): Promise<void> => {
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
    },
  ],
  [
    "covers REST: update is rejected with a validation error when baseRevisionId doesn't belong to the page",
    async (): Promise<void> => {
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
          JSON.stringify({ content: 'v2', baseRevision: { kind: 'matches', revisionId: unknownRevisionId } }),
        ),
      )

      expect(res.status).toBe(400)
    },
  ],
  [
    'covers MCP: update_wiki_page — matching baseRevisionId succeeds, stale is rejected with a conflict',
    async (): Promise<void> => {
      const { mcp } = await seedOptimisticLockFixture()
      const created = mcpData(await mcp('create_wiki_page', { title: 'MCP Locked Doc', content: 'v1' }), SlugResponse)

      await mcp('update_wiki_page', { slug: created.slug, content: 'v2' })
      const revisionsAfterFirstEdit = mcpData(await mcp('list_wiki_revisions', { slug: created.slug }), IdListResponse)
      const [staleRevision] = revisionsAfterFirstEdit

      // Matching baseRevisionId succeeds.
      const okResult = await mcp('update_wiki_page', {
        slug: created.slug,
        content: 'v3',
        baseRevision: { kind: 'matches', revisionId: staleRevision.id },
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
        baseRevision: { kind: 'matches', revisionId: staleRevision.id },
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
    },
  ],
]

describe('wiki optimistic locking (PROJ-484)', () => {
  test.for(optimisticUpdatesCases)('%s', async ([, run]) => {
    expect.hasAssertions()

    await run()
  })
})
