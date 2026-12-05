import { Schema } from 'effect'
import { describe, test, expect, assert } from 'vite-plus/test'

import { ApiResults } from '#contracts/api-results.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { seedFilesApiFixture, ENTITY_ID, mcpToolResult } from './files-test-fixture.ts'
import { env } from './fixture-api.ts'
import { seedUser, seedMember, seedToken, authHeaders, seedProject } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { readNativeJson, IdResponse, IdAndSlugResponse } from './response-json.ts'

const LinkedWikiPage = Schema.Struct({ id: Schema.String, title: Schema.String, url: Schema.String })

const WikiAttachment = Schema.Struct({ wikiPage: Schema.Unknown })

const createWikiPage = async function createWikiPage(headers: Record<string, string>): Promise<string> {
  const res = await fetchNativeApi(
    'http://localhost/api/wiki',
    requestOptionsWithBody(
      'POST',
      { ...headers, 'Content-Type': 'application/json' },
      JSON.stringify({ content: 'hello', title: 'Linked page' }),
    ),
  )
  const body = await readNativeJson(res, IdResponse)
  return body.id
}

const seedAdminWikiReference = async function seedAdminWikiReference(
  workspaceId: string,
  slug: string,
): Promise<{ adminHeaders: Record<string, string>; wikiPageId: string; wikiPageSlug: string }> {
  const adminUser = await seedUser(`admin-${await runTestEffect(fixtureUuid)}@example.com`)
  await seedMember(workspaceId, adminUser.id, 'admin')
  const adminToken = await seedToken(workspaceId, adminUser.id)
  const adminHeaders = { ...authHeaders(adminToken, slug), 'Content-Type': 'application/json' }

  const pageRes = await fetchNativeApi('http://localhost/api/wiki', {
    body: JSON.stringify({ content: 'will be deleted', title: 'Doomed page' }),
    headers: adminHeaders,
    method: 'POST',
  })
  const { id: wikiPageId, slug: wikiPageSlug } = await readNativeJson(pageRes, IdAndSlugResponse)

  return { adminHeaders, wikiPageId, wikiPageSlug }
}

const purgeExpiredWikiPage = async (wikiPageId: string, adminHeaders: Record<string, string>): Promise<void> => {
  await env.DB.prepare('UPDATE wiki_pages SET deleted_at = ? WHERE id = ?')
    .bind(currentEpochSeconds() - 31 * 24 * 60 * 60, wikiPageId)
    .run()
  await resetRateLimits()
  const purgeRes = await fetchNativeApi('http://localhost/api/wiki/purge-trash', {
    headers: adminHeaders,
    method: 'POST',
  })
  expect(purgeRes.status).toBe(200)
}

const attachmentLinkCreation: [title: string, run: () => Promise<void>][] = [
  [
    'attaches a wiki page reference and lists it with title/url',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const headers = { ...authHeaders(token, slug), 'Content-Type': 'application/json' }
      const wikiPageId = await createWikiPage(headers)

      const res = await fetchNativeApi(
        'http://localhost/api/files/links',
        requestOptionsWithBody(
          'POST',
          headers,
          JSON.stringify({
            entityId: ENTITY_ID,
            entityType: 'issue',
            kind: 'wiki_ref',
            wikiPageId,
          }),
        ),
      )
      expect(res.status).toBe(201)
      const created = await readNativeJson(res, ApiResults.apiCreateLinkAttachment)
      expect(created.kind).toBe('wiki_ref')
      const stored = await env.DB.prepare('SELECT url, linked_wiki_page_id FROM attachments WHERE id = ?')
        .bind(created.id)
        .first<{ url: string | null; linked_wiki_page_id: string | null }>()
      expect(stored?.url).toBeNull()
      expect(stored?.linked_wiki_page_id).toBe(wikiPageId)

      const listRes = await fetchNativeApi(`http://localhost/api/files?entityType=issue&entityId=${ENTITY_ID}`, {
        headers: authHeaders(token, slug),
      })
      const listShape = Schema.Array(
        Schema.Struct({
          kind: Schema.String,
          wikiPage: Schema.Union([LinkedWikiPage, Schema.Null]),
        }),
      ).pipe(Schema.mutable)
      const list = await readNativeJson(listRes, listShape)
      const entry = list.find((link) => link.kind === 'wiki_ref')
      expect(entry?.wikiPage).toMatchObject({ title: 'Linked page', id: wikiPageId })
    },
  ],

  [
    'rejects a wiki_ref for a non-existent wiki page → 404',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const requestOptions = requestOptionsWithBody(
        'POST',
        { ...authHeaders(token, slug), 'Content-Type': 'application/json' },
        JSON.stringify({
          kind: 'wiki_ref',
          entityType: 'issue',
          entityId: ENTITY_ID,
          wikiPageId: await runTestEffect(fixtureUuid),
        }),
      )
      const res = await fetchNativeApi('http://localhost/api/files/links', requestOptions)
      expect(res.status).toBe(404)
    },
  ],

  [
    'attaches a URL with a label and lists it',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const res = await fetchNativeApi(
        'http://localhost/api/files/links',
        requestOptionsWithBody(
          'POST',
          { ...authHeaders(token, slug), 'Content-Type': 'application/json' },
          JSON.stringify({
            kind: 'url',
            entityType: 'issue',
            entityId: ENTITY_ID,
            url: 'https://example.com/doc',
            label: 'Design doc',
          }),
        ),
      )
      expect(res.status).toBe(201)
      const created = await readNativeJson(res, ApiResults.apiCreateLinkAttachment)
      expect(created.kind).toBe('url')
      const stored = await env.DB.prepare('SELECT url, linked_wiki_page_id FROM attachments WHERE id = ?')
        .bind(created.id)
        .first<{ url: string | null; linked_wiki_page_id: string | null }>()
      expect(stored?.url).toBe('https://example.com/doc')
      expect(stored?.linked_wiki_page_id).toBeNull()

      const listRes = await fetchNativeApi(`http://localhost/api/files?entityType=issue&entityId=${ENTITY_ID}`, {
        headers: authHeaders(token, slug),
      })
      const listShape = Schema.Array(
        Schema.Struct({
          filename: Schema.String,
          kind: Schema.String,
          url: Schema.Union([Schema.String, Schema.Null]),
        }),
      ).pipe(Schema.mutable)
      const list = await readNativeJson(listRes, listShape)
      const entry = list.find((link) => link.kind === 'url')
      expect(entry).toMatchObject({ filename: 'Design doc', url: 'https://example.com/doc' })
    },
  ],
]

const wikiReferenceLifecycle: [title: string, run: () => Promise<void>][] = [
  [
    'handles DELETE removes a link attachment without touching R2',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const headers = { ...authHeaders(token, slug), 'Content-Type': 'application/json' }
      const createRes = await fetchNativeApi(
        'http://localhost/api/files/links',
        requestOptionsWithBody(
          'POST',
          headers,
          JSON.stringify({ kind: 'url', entityType: 'issue', entityId: ENTITY_ID, url: 'https://example.com' }),
        ),
      )
      const { id } = await readNativeJson(createRes, IdResponse)

      const delRes = await fetchNativeApi(`http://localhost/api/files/${id}`, {
        headers: authHeaders(token, slug),
        method: 'DELETE',
      })
      expect(delRes.status).toBe(204)
    },
  ],

  [
    'rejects attaching a project-scoped wiki page the caller cannot see → 404',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedFilesApiFixture()
      /*
       * The default fixture user is a plain member with no group grant, so a
       * freshly created project-scoped page is invisible to them (PROJ-311
       * default-deny). Bootstrap an admin in the same workspace to create it.
       */
      const adminUser = await seedUser(`admin-${await runTestEffect(fixtureUuid)}@example.com`)
      await seedMember(workspaceId, adminUser.id, 'admin')
      const adminToken = await seedToken(workspaceId, adminUser.id)

      const project = await seedProject(workspaceId)
      const pageRes = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({
          content: 'secret',
          projectId: project.id,
          title: 'Restricted page',
        }),
        headers: authHeaders(adminToken, slug),
        method: 'POST',
      })
      const { id: restrictedPageId } = await readNativeJson(pageRes, IdResponse)

      const res = await fetchNativeApi(
        'http://localhost/api/files/links',
        requestOptionsWithBody(
          'POST',
          { ...authHeaders(token, slug), 'Content-Type': 'application/json' },
          JSON.stringify({
            entityId: ENTITY_ID,
            entityType: 'issue',
            kind: 'wiki_ref',
            wikiPageId: restrictedPageId,
          }),
        ),
      )
      expect(res.status).toBe(404)
    },
  ],

  [
    "does not leak a project-scoped wiki page's title to a caller without project access",
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedFilesApiFixture()
      const adminUser = await seedUser(`admin-${await runTestEffect(fixtureUuid)}@example.com`)
      await seedMember(workspaceId, adminUser.id, 'admin')
      const adminToken = await seedToken(workspaceId, adminUser.id)
      const adminHeaders = { ...authHeaders(adminToken, slug), 'Content-Type': 'application/json' }

      const project = await seedProject(workspaceId)
      const pageRes = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({
          content: 'secret',
          projectId: project.id,
          title: 'Secret project page',
        }),
        headers: adminHeaders,
        method: 'POST',
      })
      const { id: restrictedPageId } = await readNativeJson(pageRes, IdResponse)

      /*
       * Admin attaches it to an entity — the attachment itself is workspace-visible,
       * only the joined wiki page details should be gated.
       */
      const entityId = await runTestEffect(fixtureUuid)
      const linkRes = await fetchNativeApi('http://localhost/api/files/links', {
        body: JSON.stringify({
          entityId,
          entityType: 'issue',
          kind: 'wiki_ref',
          wikiPageId: restrictedPageId,
        }),
        headers: adminHeaders,
        method: 'POST',
      })
      expect(linkRes.status).toBe(201)

      const listRes = await fetchNativeApi(`http://localhost/api/files?entityType=issue&entityId=${entityId}`, {
        headers: authHeaders(token, slug),
      })
      const list = await readNativeJson(
        listRes,
        Schema.Array(Schema.Struct({ kind: Schema.String, wikiPage: Schema.Unknown })).pipe(Schema.mutable),
      )
      const entry = list.find((link) => link.kind === 'wiki_ref')
      expect(entry?.wikiPage).toBeNull()
    },
  ],

  [
    'trashing the linked wiki page leaves the wiki_ref attachment in place until purge (PROJ-496)',
    async (): Promise<void> => {
      const { slug, workspaceId } = await seedFilesApiFixture()
      /*
       * Deleting a workspace-level page requires admin/owner, so create+delete
       * through a dedicated admin rather than the default member fixture.
       */
      const { adminHeaders, wikiPageId, wikiPageSlug } = await seedAdminWikiReference(workspaceId, slug)
      const entityId = await runTestEffect(fixtureUuid)
      const linkRes = await fetchNativeApi('http://localhost/api/files/links', {
        body: JSON.stringify({ entityId, entityType: 'issue', kind: 'wiki_ref', wikiPageId }),
        headers: adminHeaders,
        method: 'POST',
      })
      expect(linkRes.status).toBe(201)

      const delRes = await fetchNativeApi(`http://localhost/api/wiki/${wikiPageSlug}`, {
        headers: adminHeaders,
        method: 'DELETE',
      })
      expect(delRes.status).toBe(200)

      /*
       * PROJ-496: wiki attachment/wiki_ref cleanup (deleteWikiPageAttachments) moved
       * from delete time to purge time — the pointer attachment must still exist right
       * after the page is trashed.
       */
      const listRes = await fetchNativeApi(`http://localhost/api/files?entityType=issue&entityId=${entityId}`, {
        headers: adminHeaders,
      })
      const list = await readNativeJson(
        listRes,
        Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String, wikiPage: Schema.Unknown })).pipe(
          Schema.mutable,
        ),
      )
      const trashedEntry = list.find((link) => link.kind === 'wiki_ref')
      assert.isDefined(trashedEntry)
      /*
       * The page still exists (not yet purged) but is trashed — it must behave like the
       * existing "unavailable ref" case (a non-visible/deleted page), not resolve full
       * title/url details for a page the user can no longer see live.
       */
      expect(trashedEntry.wikiPage).toBeNull()

      await resetRateLimits()
      const metadata = await mcpToolResult(
        { workspaceId, headers: adminHeaders },
        { name: 'get_attachment', arguments: { id: trashedEntry.id } },
        WikiAttachment,
      )
      expect(metadata.wikiPage).toBeNull()

      await purgeExpiredWikiPage(wikiPageId, adminHeaders)

      await resetRateLimits()
      const listAfterPurge = await fetchNativeApi(`http://localhost/api/files?entityType=issue&entityId=${entityId}`, {
        headers: adminHeaders,
      })
      const listAfter = await readNativeJson(
        listAfterPurge,
        Schema.Array(Schema.Struct({ kind: Schema.String })).pipe(Schema.mutable),
      )
      expect(listAfter.find((link) => link.kind === 'wiki_ref')).toBeUndefined()
    },
  ],
]
describe('files API', () => {
  describe('handles POST /api/files/links (wiki_ref and url attachment kinds)', () => {
    test.for([...attachmentLinkCreation, ...wikiReferenceLifecycle])('%s', async ([, run]) => {
      expect.hasAssertions()
      await run()
    })

    test.each(['not-a-url', 'https://[broken', '/relative/path'])('rejects a malformed URL → 400: %s', async (url) => {
      const { slug, token } = await seedFilesApiFixture()
      const res = await fetchNativeApi(
        'http://localhost/api/files/links',
        requestOptionsWithBody(
          'POST',
          { ...authHeaders(token, slug), 'Content-Type': 'application/json' },
          JSON.stringify({
            entityId: ENTITY_ID,
            entityType: 'issue',
            kind: 'url',
            url,
          }),
        ),
      )
      expect(res.status).toBe(400)
    })

    test.each(['http://example.com/doc', 'mailto:review@example.com'])(
      'accepts URLs supported by the standard validator: %s',
      async (url) => {
        const { slug, token } = await seedFilesApiFixture()
        const res = await fetchNativeApi(
          'http://localhost/api/files/links',
          requestOptionsWithBody(
            'POST',
            { ...authHeaders(token, slug), 'Content-Type': 'application/json' },
            JSON.stringify({
              entityId: ENTITY_ID,
              entityType: 'issue',
              kind: 'url',
              url,
            }),
          ),
        )
        expect(res.status).toBe(201)
      },
    )
  })
})
