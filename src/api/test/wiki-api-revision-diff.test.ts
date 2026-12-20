import { expect, describe, test } from '@effect/vitest'
import { Schema } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders } from './helpers.ts'
import type { JsonRpcError, JsonRpcResult } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson, SlugResponse, IdListResponse } from './response-json.ts'
import type { WikiCase, WikiWorkspaceFixture } from './wiki-api-fixture.ts'
import { seedWorkspaceFixture, resetRateLimitAndMcpCall, resetRateLimitAndFetch, mcpData } from './wiki-api-fixture.ts'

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

const revisionComparisonsCases: WikiCase[] = [
  [
    'covers REST: diff against current defaults when `against` is omitted',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: diff between two explicit revisions',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: identical revisions diff to an empty string',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: an unknown `against` revision id 404s',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: an unknown revisionId 404s',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers MCP: get_wiki_revision_diff parity with REST',
    async (): Promise<void> => {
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
    },
  ],
  [
    'restore is a plain update_wiki_page call with old content — new revision, never rewrites history',
    async (): Promise<void> => {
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
            baseRevision: { kind: 'matches', revisionId: latest.id },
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
    },
  ],
  [
    'restore with a baseRevisionId stale from open history is a 409, not a silent overwrite',
    async (): Promise<void> => {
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
            baseRevision: { kind: 'matches', revisionId: staleLatest.id },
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
    },
  ],
  [
    'restoring a revision whose frontmatter no longer validates fails cleanly — 400, no partial write',
    async (): Promise<void> => {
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
            baseRevision: { kind: 'matches', revisionId: latest.id },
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
    },
  ],
]

describe('wiki revision diff (PROJ-492)', () => {
  test.for(revisionComparisonsCases)('%s', async ([, run]) => {
    expect.hasAssertions()

    await run()
  })
})
