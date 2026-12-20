import { expect, describe, test } from '@effect/vitest'
import { Schema } from 'effect'

import { ApiResults } from '#contracts/api-results.ts'
import { wikiRevisionAt } from '#contracts/inputs/wiki.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedUser, seedMember, seedToken } from './helpers.ts'
import type { JsonRpcError, JsonRpcResult } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { readNativeJson, IdAndSlugResponse, IdListResponse } from './response-json.ts'
import type { WikiCase, WikiWorkspaceFixture } from './wiki-api-fixture.ts'
import {
  seedWikiAdminWorkspaceFixture,
  resetRateLimitAndFetch,
  readWikiBaseRevision,
  mcpCall,
  isMcpError,
  mcpData,
} from './wiki-api-fixture.ts'

const seedAdminWikiDraftFixture = async function seedAdminWikiDraftFixture(): Promise<
  WikiWorkspaceFixture & {
    createPage: (pageSlug: string, title: string, content?: string) => Promise<{ id: string; slug: string }>
    req: (url: string, opts?: RequestInit) => Promise<Response>
  }
> {
  const { token, slug, workspaceId } = await seedWikiAdminWorkspaceFixture()

  const createPage = async function createPage(
    pageSlug: string,
    title: string,
    content = '',
  ): Promise<{ id: string; slug: string }> {
    const res = await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody('POST', authHeaders(token, slug), JSON.stringify({ content, slug: pageSlug, title })),
    )

    expect(res.status).toBe(201)

    return readNativeJson(res, IdAndSlugResponse)
  }

  return { createPage, req: resetRateLimitAndFetch, slug, token, workspaceId }
}

const expectNoDraft = async function expectNoDraft(url: string, headers: Record<string, string>): Promise<void> {
  const response = await resetRateLimitAndFetch(url, { headers })

  expect(response.status).toBe(200)
  await expect(response.json()).resolves.toStrictEqual({ kind: 'missing' })
}

const serverDraftsCases: WikiCase[] = [
  [
    'covers REST: no draft returns a missing state, saving upserts, discarding clears it',
    async (): Promise<void> => {
      const { createPage, req, slug, token } = await seedAdminWikiDraftFixture()
      const page = await createPage('draft-page', 'Draft Page', 'original content')

      const url = `http://localhost/api/wiki/${page.slug}/draft`
      const headers = authHeaders(token, slug)
      await expectNoDraft(url, headers)

      const saveRes = await req(
        `http://localhost/api/wiki/${page.slug}/draft`,
        requestOptionsWithBody(
          'PUT',
          authHeaders(token, slug),
          JSON.stringify({ title: 'Draft Page', content: 'draft v1' }),
        ),
      )

      expect(saveRes.status).toBe(200)

      const initialDraft = await req(`http://localhost/api/wiki/${page.slug}/draft`, {
        headers: authHeaders(token, slug),
      })

      await expect(initialDraft.json()).resolves.toMatchObject({
        kind: 'found',
        draft: { content: 'draft v1', title: 'Draft Page' },
      })

      // Saving again upserts in place — no accumulation of draft rows.
      await req(
        `http://localhost/api/wiki/${page.slug}/draft`,
        requestOptionsWithBody(
          'PUT',
          authHeaders(token, slug),
          JSON.stringify({ title: 'Draft Page', content: 'draft v2' }),
        ),
      )
      const updatedDraft = await req(`http://localhost/api/wiki/${page.slug}/draft`, {
        headers: authHeaders(token, slug),
      })

      await expect(updatedDraft.json()).resolves.toMatchObject({ kind: 'found', draft: { content: 'draft v2' } })

      const discardRes = await req(`http://localhost/api/wiki/${page.slug}/draft`, {
        headers: authHeaders(token, slug),
        method: 'DELETE',
      })

      expect(discardRes.status).toBe(200)

      await expectNoDraft(url, headers)
    },
  ],
  [
    "drafts are per-user — one user's draft is invisible to another",
    async (): Promise<void> => {
      const { createPage, req, slug, token, workspaceId } = await seedAdminWikiDraftFixture()
      const page = await createPage('draft-per-user', 'Draft Per User', 'content')
      const uuid = await runTestEffect(fixtureUuid)
      const other = await seedUser(`other-${uuid.slice(0, 8)}@example.com`)
      await seedMember(workspaceId, other.id, 'admin')
      const otherToken = await seedToken(workspaceId, other.id)

      await req(
        `http://localhost/api/wiki/${page.slug}/draft`,
        requestOptionsWithBody(
          'PUT',
          authHeaders(token, slug),
          JSON.stringify({ title: 'Draft Per User', content: 'mine' }),
        ),
      )

      const otherGet = await req(`http://localhost/api/wiki/${page.slug}/draft`, {
        headers: authHeaders(otherToken, slug),
      })

      await expect(otherGet.json()).resolves.toStrictEqual({ kind: 'missing' })
    },
  ],
  [
    "publishing the draft's content via the normal update path works; discarding after publish clears it",
    async (): Promise<void> => {
      const { createPage, req, slug, token } = await seedAdminWikiDraftFixture()
      const page = await createPage('draft-publish', 'Draft Publish', 'v0')
      const pageRes = await req(`http://localhost/api/wiki/${page.slug}`, {
        headers: authHeaders(token, slug),
      })
      const pageBody = await readNativeJson(pageRes, Schema.Struct({ updated_at: Schema.Number }))

      const baseRevisionId = await readWikiBaseRevision(page.slug, authHeaders(token, slug))

      await req(
        `http://localhost/api/wiki/${page.slug}/draft`,
        requestOptionsWithBody(
          'PUT',
          authHeaders(token, slug),
          JSON.stringify({
            baseRevisionId,
            content: 'draft content',
            title: 'Draft Publish',
          }),
        ),
      )

      /*
       * Publish reuses the EXISTING conflict-checked update path — not a separate
       * draft-publish endpoint — with the draft's own baseRevisionId.
       */
      const baseRevision = wikiRevisionAt(baseRevisionId)
      const publishRes = await req(
        `http://localhost/api/wiki/${page.slug}`,
        requestOptionsWithBody(
          'PUT',
          authHeaders(token, slug),
          JSON.stringify({ baseRevision, content: 'draft content' }),
        ),
      )

      expect(publishRes.status).toBe(200)
      expect(pageBody.updated_at).toBeDefined()

      const discardRes = await req(`http://localhost/api/wiki/${page.slug}/draft`, {
        headers: authHeaders(token, slug),
        method: 'DELETE',
      })

      expect(discardRes.status).toBe(200)

      const getRes = await req(`http://localhost/api/wiki/${page.slug}/draft`, {
        headers: authHeaders(token, slug),
      })

      await expect(getRes.json()).resolves.toStrictEqual({ kind: 'missing' })
    },
  ],
  [
    'a stale baseRevisionId on publish still hits the normal 409 — no separate draft conflict mechanism',
    async (): Promise<void> => {
      const { createPage, req, slug, token } = await seedAdminWikiDraftFixture()
      const page = await createPage('draft-conflict', 'Draft Conflict', 'v0')

      /*
       * Establish a first revision, and capture its id the way startEdit() would —
       * this is the baseRevisionId the draft freezes and later resubmits on publish.
       */
      await req(
        `http://localhost/api/wiki/${page.slug}`,
        requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: 'v1' })),
      )
      const revRes = await req(`http://localhost/api/wiki/${page.slug}/revisions`, {
        headers: authHeaders(token, slug),
      })
      const revisions = await readNativeJson(revRes, IdListResponse)
      const draftBaseRevisionId = revisions[0]?.id

      expect(isNonEmptyText(draftBaseRevisionId)).toBe(true)

      // Save a draft frozen at that revision, exactly as the client's autosave would.
      await req(
        `http://localhost/api/wiki/${page.slug}/draft`,
        requestOptionsWithBody(
          'PUT',
          authHeaders(token, slug),
          JSON.stringify({
            baseRevisionId: draftBaseRevisionId,
            content: 'in-progress draft edit',
            title: 'Draft Conflict',
          }),
        ),
      )

      /*
       * Someone else's edit advances the page's latest revision past what the draft
       * was based on.
       */
      await req(
        `http://localhost/api/wiki/${page.slug}`,
        requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: "someone else's edit" })),
      )

      /*
       * Publish resubmits the DRAFT's own (now-stale) baseRevisionId — exactly what
       * useWikiEditing's save() sends after a restoreDraft() — and must hit the same
       * 409 conflict path as any other stale edit.
       */
      const baseRevision = wikiRevisionAt(draftBaseRevisionId)
      const publishRes = await req(
        `http://localhost/api/wiki/${page.slug}`,
        requestOptionsWithBody(
          'PUT',
          authHeaders(token, slug),
          JSON.stringify({ baseRevision, content: 'stale draft content' }),
        ),
      )

      expect(publishRes.status).toBe(409)
    },
  ],
  [
    'trashing a page (cascade or not) leaves its draft rows in place until purge (PROJ-496)',
    async (): Promise<void> => {
      const { createPage, req, slug, token, workspaceId } = await seedAdminWikiDraftFixture()
      const parent = await createPage('draft-delete-parent', 'Draft Delete Parent', 'content')
      const childResponse = await req(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(token, slug),
          JSON.stringify({
            title: 'Draft Delete Child',
            content: 'content',
            slug: 'draft-delete-child',
            parentId: parent.id,
          }),
        ),
      )
      const child = await readNativeJson(childResponse, IdAndSlugResponse)

      const parentDraft = await req(
        `http://localhost/api/wiki/${parent.slug}/draft`,
        requestOptionsWithBody(
          'PUT',
          authHeaders(token, slug),
          JSON.stringify({ title: 'Draft Delete Parent', content: 'draft' }),
        ),
      )
      const childDraft = await req(
        `http://localhost/api/wiki/${child.slug}/draft`,
        requestOptionsWithBody(
          'PUT',
          authHeaders(token, slug),
          JSON.stringify({ title: 'Draft Delete Child', content: 'draft' }),
        ),
      )

      expect([parentDraft.status, childDraft.status]).toStrictEqual([200, 200])

      const rows = await env.DB.prepare('SELECT page_id FROM wiki_drafts WHERE workspace_id = ?')
        .bind(workspaceId)
        .all()

      expect(rows.results).toHaveLength(2)

      const delRes = await req(`http://localhost/api/wiki/${parent.slug}?cascade=true`, {
        headers: authHeaders(token, slug),
        method: 'DELETE',
      })
      /*
       * PROJ-496: draft cleanup moved to purge time — trashing the page (even cascaded)
       * leaves the draft rows untouched.
       */
      const rowsAfterDelete = await env.DB.prepare('SELECT page_id FROM wiki_drafts WHERE workspace_id = ?')
        .bind(workspaceId)
        .all()

      expect({ status: delRes.status, drafts: rowsAfterDelete.results.length }).toStrictEqual({
        status: 200,
        drafts: 2,
      })

      // Backdate past the 30-day retention window and purge.
      await env.DB.prepare('UPDATE wiki_pages SET deleted_at = ? WHERE workspace_id = ? AND deleted_at IS NOT NULL')
        .bind(currentEpochSeconds() - 31 * 24 * 60 * 60, workspaceId)
        .run()
      const purgeRes = await req('http://localhost/api/wiki/purge-trash', {
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(purgeRes.status).toBe(200)

      const rowsAfterPurge = await env.DB.prepare('SELECT page_id FROM wiki_drafts WHERE workspace_id = ?')
        .bind(workspaceId)
        .all()

      expect(rowsAfterPurge.results).toHaveLength(0)
    },
  ],
  [
    'validation: title and content are required on save',
    async (): Promise<void> => {
      const { createPage, req, slug, token } = await seedAdminWikiDraftFixture()
      const page = await createPage('draft-validation', 'Draft Validation', 'content')
      const res = await req(
        `http://localhost/api/wiki/${page.slug}/draft`,
        requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ title: '' })),
      )

      expect(res.status).toBe(400)
    },
  ],
  [
    'covers MCP: save_wiki_draft / get_wiki_draft / discard_wiki_draft mirror the REST behavior',
    async (): Promise<void> => {
      const { createPage, slug, token, workspaceId } = await seedAdminWikiDraftFixture()
      const mcp = async function mcp<T>(name: string, args: unknown): Promise<JsonRpcError | JsonRpcResult<T>> {
        await resetRateLimits()
        return mcpCall<T>(workspaceId, { arguments: args, name }, authHeaders(token, slug))
      }
      const page = await createPage('mcp-draft', 'MCP Draft', 'content')

      const saveRes = await mcp(
        'save_wiki_draft',
        fieldsInOrder([
          ['slug', page.slug],
          ['title', 'MCP Draft'],
          ['content', 'mcp draft content'],
        ]),
      )

      expect(isMcpError(saveRes)).toBe(false)

      const draft = mcpData(await mcp('get_wiki_draft', { slug: page.slug }), ApiResults.apiGetWikiDraft)

      expect(draft).toMatchObject({ kind: 'found', draft: { content: 'mcp draft content' } })

      const discardRes = await mcp('discard_wiki_draft', { slug: page.slug })

      expect(isMcpError(discardRes)).toBe(false)

      const afterDiscard = mcpData(await mcp('get_wiki_draft', { slug: page.slug }), ApiResults.apiGetWikiDraft)

      expect(afterDiscard).toStrictEqual({ kind: 'missing' })
    },
  ],
]

describe('wiki server-side drafts (PROJ-495)', () => {
  test.for(serverDraftsCases)('%s', async ([, run]) => {
    expect.hasAssertions()

    await run()
  })
})
