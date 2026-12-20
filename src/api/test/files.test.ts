import { describe, test, expect } from '@effect/vitest'
import { Schema } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { ENTITY_ID, seedFilesApiFixture } from './files-test-fixture.ts'
import { env } from './fixture-api.ts'
import { authHeaders, seedFixture } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { readNativeJson, IdResponse, ErrorMessageResponse } from './response-json.ts'

const makeUploadRequest = async function makeUploadRequest(
  token: string,
  slug: string,
  options?: { content?: string; filename?: string },
): Promise<Response> {
  const form = new FormData()
  const content = options?.content ?? 'hello world'
  const filename = options?.filename ?? 'test.txt'
  form.append('file', new File([content], filename, { type: 'text/plain' }))
  form.append('entityType', 'issue')
  form.append('entityId', ENTITY_ID)
  return fetchNativeApi('http://localhost/api/files', {
    body: form,
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Workspace-Slug': slug,
    },
    method: 'POST',
  })
}

const scenarios: [title: string, run: () => Promise<void>][] = [
  [
    'handles GET /api/files lists attachments for an entity',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      // Upload two files for the same entity
      await makeUploadRequest(token, slug, { content: 'content a', filename: 'a.txt' })
      await makeUploadRequest(token, slug, { content: 'content b', filename: 'b.txt' })

      const res = await fetchNativeApi(`http://localhost/api/files?entityType=issue&entityId=${ENTITY_ID}`, {
        headers: authHeaders(token, slug),
      })

      expect(res.status).toBe(200)

      const list = await readNativeJson(
        res,
        Schema.Array(
          Schema.Struct({
            contentType: Schema.String,
            createdAt: Schema.Number,
            filename: Schema.String,
            id: Schema.String,
            size: Schema.Number,
          }),
        ).pipe(Schema.mutable),
      )

      expect(list).toHaveLength(2)
      expect(list.map((attachment) => attachment.filename).toSorted()).toStrictEqual(['a.txt', 'b.txt'])
      expect(list[0]).toMatchObject({ contentType: 'text/plain' })
    },
  ],

  [
    'handles GET /api/files returns 400 for missing entityId',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const res = await fetchNativeApi('http://localhost/api/files?entityType=issue', {
        headers: authHeaders(token, slug),
      })

      expect(res.status).toBe(400)
    },
  ],

  [
    'handles GET /api/files returns empty array when no attachments exist',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const res = await fetchNativeApi(
        `http://localhost/api/files?entityType=issue&entityId=${await runTestEffect(fixtureUuid)}`,
        {
          headers: authHeaders(token, slug),
        },
      )

      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toStrictEqual([])
    },
  ],

  [
    'handles POST /api/files uploads and returns file metadata',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const res = await makeUploadRequest(token, slug)

      expect(res.status).toBe(201)

      const body = await readNativeJson(
        res,
        Schema.Struct({ contentType: Schema.String, filename: Schema.String, id: Schema.String, size: Schema.Number }),
      )

      expect(isNonEmptyText(body.id)).toBe(true)
      expect(body.filename).toBe('test.txt')
      expect(body.contentType).toBe('text/plain')
      expect(body.size).toBe('hello world'.length)
    },
  ],

  [
    'handles GET /api/files/:id returns the uploaded content',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const uploadRes = await makeUploadRequest(token, slug, { content: 'round-trip content', filename: 'data.txt' })
      const { id } = await readNativeJson(uploadRes, IdResponse)

      const getRes = await fetchNativeApi(`http://localhost/api/files/${id}`, {
        headers: authHeaders(token, slug),
      })

      expect(getRes.status).toBe(200)
      // The text/plain media type is not in the inline allowlist — served as octet-stream to prevent XSS
      expect(getRes.headers.get('Content-Type')).toBe('application/octet-stream')
      expect(getRes.headers.get('Content-Disposition')).toContain('attachment')
      expect(getRes.headers.get('X-Content-Type-Options')).toBe('nosniff')

      const text = await getRes.text()

      expect(text).toBe('round-trip content')
    },
  ],

  [
    'handles GET /api/files/:id serves images inline with their original content type',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const form = new FormData()
      // 1x1 transparent GIF
      const gifBytes = new Uint8Array([
        71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 128, 0, 0, 255, 255, 255, 0, 0, 0, 33, 249, 4, 0, 0, 0, 0, 0, 44, 0, 0, 0,
        0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0, 59,
      ])
      form.append('file', new File([gifBytes], 'img.gif', { type: 'image/gif' }))
      form.append('entityType', 'issue')
      form.append('entityId', ENTITY_ID)
      const uploadRes = await fetchNativeApi('http://localhost/api/files', {
        body: form,
        headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Slug': slug },
        method: 'POST',
      })
      const { id } = await readNativeJson(uploadRes, IdResponse)

      const getRes = await fetchNativeApi(`http://localhost/api/files/${id}`, {
        headers: authHeaders(token, slug),
      })

      expect(getRes.status).toBe(200)
      expect(getRes.headers.get('Content-Type')).toBe('image/gif')
      expect(getRes.headers.get('Content-Disposition')).toContain('inline')
    },
  ],

  [
    'handles GET /api/files/:id/metadata returns the attachment metadata',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const uploadRes = await makeUploadRequest(token, slug, { content: 'meta content', filename: 'meta.txt' })
      const { id } = await readNativeJson(uploadRes, IdResponse)

      const res = await fetchNativeApi(`http://localhost/api/files/${id}/metadata`, {
        headers: authHeaders(token, slug),
      })

      expect(res.status).toBe(200)

      const body = await readNativeJson(
        res,
        Schema.Struct({ contentType: Schema.String, filename: Schema.String, id: Schema.String }),
      )

      expect(body.id).toBe(id)
      expect(body.filename).toBe('meta.txt')
      expect(body.contentType).toBe('text/plain')
    },
  ],

  [
    'handles GET /api/files/:id/metadata returns 404 for an unknown id',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const res = await fetchNativeApi(`http://localhost/api/files/${await runTestEffect(fixtureUuid)}/metadata`, {
        headers: authHeaders(token, slug),
      })

      expect(res.status).toBe(404)
    },
  ],

  [
    'handles DELETE /api/files/:id removes the file',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const uploadRes = await makeUploadRequest(token, slug)
      const { id } = await readNativeJson(uploadRes, IdResponse)

      const delRes = await fetchNativeApi(`http://localhost/api/files/${id}`, {
        headers: authHeaders(token, slug),
        method: 'DELETE',
      })

      expect(delRes.status).toBe(204)

      const getRes = await fetchNativeApi(`http://localhost/api/files/${id}`, {
        headers: authHeaders(token, slug),
      })

      expect(getRes.status).toBe(404)
    },
  ],

  /*
   * PROJ-494: an inline <img> tag rendering an attachment in wiki content can't set a
   * custom X-Workspace-Slug header, so GET falls back to a `?workspace=` query param.
   */
  [
    'handles GET /api/files/:id resolves the workspace from a ?workspace= query param when no header is sent',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const uploadRes = await makeUploadRequest(token, slug, { content: 'query-param content', filename: 'q.txt' })
      const { id } = await readNativeJson(uploadRes, IdResponse)

      const getRes = await fetchNativeApi(`http://localhost/api/files/${id}?workspace=${slug}`, {
        headers: { Authorization: `Bearer ${token}` },
      })

      expect(getRes.status).toBe(200)
      await expect(getRes.text()).resolves.toBe('query-param content')
    },
  ],

  [
    'handles GET /api/files/:id via ?workspace= still 404s for a file in a different workspace',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const uploadRes = await makeUploadRequest(token, slug, { content: 'content', filename: 'q2.txt' })
      const { id } = await readNativeJson(uploadRes, IdResponse)

      const other = await seedFixture()
      const getRes = await fetchNativeApi(`http://localhost/api/files/${id}?workspace=${other.workspace.slug}`, {
        headers: { Authorization: `Bearer ${other.token}` },
      })

      expect(getRes.status).toBe(404)
    },
  ],

  [
    'handles POST /api/files does not honor ?workspace= — the header is still required',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const form = new FormData()
      form.append('file', new File(['data'], 'f.txt', { type: 'text/plain' }))
      form.append('entityType', 'issue')
      form.append('entityId', ENTITY_ID)
      const res = await fetchNativeApi(`http://localhost/api/files?workspace=${slug}`, {
        body: form,
        headers: { Authorization: `Bearer ${token}` },
        method: 'POST',
      })

      expect(res.status).toBe(400)
    },
  ],

  [
    'handles GET /api/files/:id returns 404 for a different workspace',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const uploadRes = await makeUploadRequest(token, slug)
      const { id } = await readNativeJson(uploadRes, IdResponse)

      // Second workspace — different member
      const other = await seedFixture()

      const getRes = await fetchNativeApi(`http://localhost/api/files/${id}`, {
        headers: authHeaders(other.token, other.workspace.slug),
      })

      expect(getRes.status).toBe(404)
    },
  ],

  [
    'handles DELETE /api/files/:id returns 404 when accessed from a different workspace',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const uploadRes = await makeUploadRequest(token, slug)
      const { id } = await readNativeJson(uploadRes, IdResponse)

      const other = await seedFixture()

      const delRes = await fetchNativeApi(`http://localhost/api/files/${id}`, {
        headers: authHeaders(other.token, other.workspace.slug),
        method: 'DELETE',
      })

      expect(delRes.status).toBe(404)
    },
  ],

  [
    'handles POST /api/files rejects unauthenticated requests',
    async (): Promise<void> => {
      await seedFilesApiFixture()
      const form = new FormData()
      form.append('file', new File(['data'], 'f.txt', { type: 'text/plain' }))
      form.append('entityType', 'issue')
      form.append('entityId', ENTITY_ID)
      const res = await fetchNativeApi('http://localhost/api/files', { body: form, method: 'POST' })

      expect(res.status).toBe(401)
    },
  ],

  [
    'handles POST /api/files rejects invalid entityType',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const form = new FormData()
      form.append('file', new File(['data'], 'f.txt', { type: 'text/plain' }))
      form.append('entityType', 'project')
      form.append('entityId', ENTITY_ID)
      const res = await fetchNativeApi('http://localhost/api/files', {
        body: form,
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Workspace-Slug': slug,
        },
        method: 'POST',
      })

      expect(res.status).toBe(400)
    },
  ],

  [
    'handles POST /api/files rejects disallowed content type (text/html) → 415',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const form = new FormData()
      form.append('file', new File(['<html>evil</html>'], 'evil.html', { type: 'text/html' }))
      form.append('entityType', 'issue')
      form.append('entityId', ENTITY_ID)
      const res = await fetchNativeApi('http://localhost/api/files', {
        body: form,
        headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Slug': slug },
        method: 'POST',
      })

      expect(res.status).toBe(415)

      const body = await readNativeJson(res, ErrorMessageResponse)

      expect(body.error).toBe('File type not allowed')
    },
  ],

  [
    'handles POST /api/files rejects empty content type → 415',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const form = new FormData()
      form.append('file', new File(['data'], 'noext', { type: '' }))
      form.append('entityType', 'issue')
      form.append('entityId', ENTITY_ID)
      const res = await fetchNativeApi('http://localhost/api/files', {
        body: form,
        headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Slug': slug },
        method: 'POST',
      })

      expect(res.status).toBe(415)

      const body = await readNativeJson(res, ErrorMessageResponse)

      expect(body.error).toBe('File type not allowed')
    },
  ],

  [
    'handles POST /api/files rejects a file over 50 MB → 413',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const big = new Uint8Array(50 * 1024 * 1024 + 1)
      const form = new FormData()
      form.append('file', new File([big], 'big.png', { type: 'image/png' }))
      form.append('entityType', 'issue')
      form.append('entityId', ENTITY_ID)
      const res = await fetchNativeApi('http://localhost/api/files', {
        body: form,
        headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Slug': slug },
        method: 'POST',
      })

      expect(res.status).toBe(413)

      const body = await readNativeJson(res, ErrorMessageResponse)

      expect(body.error).toBe('File too large (max 50 MB)')
    },
  ],

  [
    'handles POST /api/files accepts wiki_page entityType',
    async (): Promise<void> => {
      const { slug, token } = await seedFilesApiFixture()
      const wikiPageId = await runTestEffect(fixtureUuid)
      const form = new FormData()
      form.append('file', new File(['wiki content'], 'wiki.txt', { type: 'text/plain' }))
      form.append('entityType', 'wiki_page')
      form.append('entityId', wikiPageId)
      const res = await fetchNativeApi('http://localhost/api/files', {
        body: form,
        headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Slug': slug },
        method: 'POST',
      })

      expect(res.status).toBe(201)

      const body = await readNativeJson(res, Schema.Struct({ filename: Schema.String, id: Schema.String }))

      expect(body.filename).toBe('wiki.txt')

      // Can list the attachment back
      const listRes = await fetchNativeApi(`http://localhost/api/files?entityType=wiki_page&entityId=${wikiPageId}`, {
        headers: authHeaders(token, slug),
      })

      expect(listRes.status).toBe(200)

      const list = await readNativeJson(
        listRes,
        Schema.Array(Schema.Struct({ filename: Schema.String })).pipe(Schema.mutable),
      )

      expect(list).toHaveLength(1)
      expect(list[0].filename).toBe('wiki.txt')
    },
  ],

  [
    'handles POST /api/files rejects when workspace quota would be exceeded → 413',
    async (): Promise<void> => {
      const { slug, token, userId, workspaceId } = await seedFilesApiFixture()
      // 1 GB
      const QUOTA = 1024 * 1024 * 1024
      const now = currentEpochSeconds()
      // Insert a fake attachment that consumes all but 1 byte of the quota
      await env.DB.prepare(
        `INSERT INTO attachments (id, workspace_id, r2_key, filename, content_type, size, entity_type,
       entity_id, created_by_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          await runTestEffect(fixtureUuid),
          workspaceId,
          'fake/r2key',
          'existing.png',
          'image/png',
          QUOTA - 1,
          'issue',
          ENTITY_ID,
          userId,
          now,
        )
        .run()

      // A 2-byte upload pushes total to QUOTA + 1, exceeding the limit
      const form = new FormData()
      form.append('file', new File(['xy'], 'tiny.png', { type: 'image/png' }))
      form.append('entityType', 'issue')
      form.append('entityId', ENTITY_ID)
      const res = await fetchNativeApi('http://localhost/api/files', {
        body: form,
        headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Slug': slug },
        method: 'POST',
      })

      expect(res.status).toBe(413)

      const body = await readNativeJson(res, ErrorMessageResponse)

      expect(body.error).toBe('Workspace storage quota exceeded (1024 MB)')
    },
  ],
]

describe('files API', () => {
  test.for(scenarios)('%s', async ([, run]) => {
    expect.hasAssertions()

    await run()
  })
})
