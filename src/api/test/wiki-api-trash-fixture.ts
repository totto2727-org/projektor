import { Predicate, String } from 'effect'
import { expect } from 'vite-plus/test'

import { HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { currentEpochSeconds, SECONDS_PER_DAY } from '#contracts/time.ts'

import { env } from './fixture-api.ts'
import { authHeaders } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson, IdAndSlugResponse, IdResponse } from './response-json.ts'
import { seedWikiAdminWorkspaceFixture, resetRateLimitAndFetch } from './wiki-api-fixture.ts'
import type { WikiWorkspaceFixture } from './wiki-api-fixture.ts'

const expiredTrashAgeDays = 31
const expiredTrashAgeSeconds = expiredTrashAgeDays * SECONDS_PER_DAY

export const seedAdminWikiTrashFixture = async function seedAdminWikiTrashFixture(): Promise<
  WikiWorkspaceFixture & {
    prepareExpiredTrash: (seconds?: number) => D1PreparedStatement
    createPage: (
      title: string,
      content: string,
      opts?: Record<string, unknown>,
    ) => Promise<{ id: string; slug: string }>
    req: (url: string, opts?: RequestInit) => Promise<Response>
    trashPage: (pageSlug: string, cascade?: boolean) => Promise<void>
  }
> {
  const { token, slug, workspaceId } = await seedWikiAdminWorkspaceFixture()

  const createPage = async function createPage(
    title: string,
    content: string,
    opts?: Record<string, unknown>,
  ): Promise<{ id: string; slug: string }> {
    const res = await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody('POST', authHeaders(token, slug), JSON.stringify({ title, content, ...opts })),
    )
    expect(res.status).toBe(HTTP_CREATED)
    return readNativeJson(res, IdAndSlugResponse)
  }

  const trashPage = async function trashPage(pageSlug: string, cascade = false): Promise<void> {
    const res = await resetRateLimitAndFetch(`http://localhost/api/wiki/${pageSlug}${cascade ? '?cascade=true' : ''}`, {
      method: 'DELETE',
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(HTTP_OK)
  }

  const prepareExpiredTrash = function prepareExpiredTrash(seconds = expiredTrashAgeSeconds): D1PreparedStatement {
    return env.DB.prepare(
      'UPDATE wiki_pages SET deleted_at = ? WHERE workspace_id = ? AND deleted_at IS NOT NULL',
    ).bind(currentEpochSeconds() - seconds, workspaceId)
  }

  return { prepareExpiredTrash, createPage, req: resetRateLimitAndFetch, slug, token, trashPage, workspaceId }
}

export const uploadPurgeAttachment = async function uploadPurgeAttachment(
  pageId: string,
  { slug, token }: { slug: string; token: string },
  req: typeof resetRateLimitAndFetch,
): Promise<{ oldAttachmentId: string; oldR2Key: string | undefined }> {
  const oldForm = new FormData()
  oldForm.append('file', new File(['old'], 'old.txt', { type: 'text/plain' }))
  oldForm.append('entityType', 'wiki_page')
  oldForm.append('entityId', pageId)
  const oldUploadRes = await req(
    'http://localhost/api/files',
    requestOptionsWithBody('POST', { Authorization: `Bearer ${token}`, 'X-Workspace-Slug': slug }, oldForm),
  )
  const { id: oldAttachmentId } = await readNativeJson(oldUploadRes, IdResponse)
  const resolvedValue = await env.DB.prepare('SELECT r2_key FROM attachments WHERE id = ?')
    .bind(oldAttachmentId)
    .first<{ r2_key: string }>()
  return { oldAttachmentId, oldR2Key: resolvedValue?.r2_key }
}

const expectPurgedPageIndexes = async function expectPurgedPageIndexes(pageId: string): Promise<void> {
  await expect(
    env.DB.prepare('SELECT page_id FROM wiki_fts WHERE page_id = ?').bind(pageId).first(),
  ).resolves.toBeNull()
  await expect(
    env.DB.prepare('SELECT id FROM wiki_links WHERE source_page_id = ?').bind(pageId).first(),
  ).resolves.toBeNull()
  await expect(
    env.DB.prepare('SELECT page_id FROM wiki_watchers WHERE page_id = ?').bind(pageId).first(),
  ).resolves.toBeNull()
  await expect(
    env.DB.prepare('SELECT page_id FROM wiki_drafts WHERE page_id = ?').bind(pageId).first(),
  ).resolves.toBeNull()
  await expect(
    env.DB.prepare('SELECT id FROM wiki_redirects WHERE page_id = ?').bind(pageId).first(),
  ).resolves.toBeNull()
}

export const expectPurgedWikiDependents = async function expectPurgedWikiDependents(
  pageId: string,
  attachmentId: string,
  r2Key: string | undefined,
): Promise<void> {
  await expect(env.DB.prepare('SELECT id FROM wiki_pages WHERE id = ?').bind(pageId).first()).resolves.toBeNull()
  await expect(env.DB.prepare('SELECT id FROM attachments WHERE id = ?').bind(attachmentId).first()).resolves.toBeNull()
  if (Predicate.isNotNullish(r2Key) && String.isNonEmpty(r2Key)) {
    await expect(env.R2.get(r2Key)).resolves.toBeNull()
  }
  await expectPurgedPageIndexes(pageId)
}
