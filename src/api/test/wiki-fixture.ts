import { assert, expect } from '@effect/vitest'
import { Predicate, String } from 'effect'

import { HTTP_CREATED } from '#contracts/http-status.ts'
import { runIndexedInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedFixture } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { readNativeJson, IdResponse } from './response-json.ts'
import type { WikiWorkspaceFixture } from './wiki-api-fixture.ts'

const lastIndex = -1
const fixtureEpochSeconds = 1000

type WikiPageRowFixtureInput = Readonly<{
  pageSlug: string
  pageWorkspaceId: string
  projectId?: string
  title: string
}>

export const seedWikiApiFixture = async function seedWikiApiFixture(): Promise<
  WikiWorkspaceFixture & {
    seedWikiPageRow: (row: WikiPageRowFixtureInput) => Promise<void>
    userId: string
  }
> {
  const { token, workspace, user } = await seedFixture()
  const userId = user.id

  const seedWikiPageRow = async function seedWikiPageRow({
    pageWorkspaceId,
    projectId,
    pageSlug,
    title,
  }: WikiPageRowFixtureInput): Promise<void> {
    const projectIdParams = Predicate.isNotNullish(projectId) ? [projectId] : []
    await env.DB.prepare(
      `INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content, created_by_id, updated_by_id, created_at, updated_at, tags, owners, is_template) VALUES (?, ?, ${projectIdParams.length ? '?' : 'NULL'}, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', 0)`,
    )
      .bind(
        pageSlug,
        pageWorkspaceId,
        ...projectIdParams,
        pageSlug,
        title,
        'body',
        userId,
        userId,
        fixtureEpochSeconds,
        fixtureEpochSeconds,
      )
      .run()
  }

  return { seedWikiPageRow, slug: workspace.slug, token, userId, workspaceId: workspace.id }
}

export const uploadFileToPage = async function uploadFileToPage(
  uploadToken: string,
  uploadWorkspaceSlug: string,
  pageId: string,
): Promise<{ attachmentId: string; r2Key: string }> {
  const form = new FormData()
  form.append('file', new File(['attachment content'], 'doc.txt', { type: 'text/plain' }))
  form.append('entityType', 'wiki_page')
  form.append('entityId', pageId)
  const res = await fetchNativeApi('http://localhost/api/files', {
    body: form,
    headers: { Authorization: `Bearer ${uploadToken}`, 'X-Workspace-Slug': uploadWorkspaceSlug },
    method: 'POST',
  })
  const { id } = await readNativeJson(res, IdResponse)
  const row = await env.DB.prepare('SELECT r2_key FROM attachments WHERE id = ?').bind(id).first<{ r2_key: string }>()
  assert.exists(row)
  return { attachmentId: id, r2Key: row.r2_key }
}

export const seedPageChain = async function seedPageChain(
  headers: Record<string, string>,
  prefix: string,
  depth: number,
): Promise<string> {
  const ids: string[] = []
  await runIndexedInOrder(depth, async (index): Promise<void> => {
    const parentId = ids.at(lastIndex)
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        title: `${prefix} ${index}`,
        content: '',
        parentId: String.isEmpty(parentId ?? '') ? undefined : parentId,
      }),
      headers,
      method: 'POST',
    })
    expect(res.status).toBe(HTTP_CREATED)
    const created = await readNativeJson(res, IdResponse)
    ids.push(created.id)
  })
  const last = ids.at(lastIndex)
  assert.exists(last)
  return last
}
