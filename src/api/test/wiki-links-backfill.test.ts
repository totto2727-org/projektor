import { assert, afterEach, describe, expect, test, vi } from '@effect/vitest'

import { ApiResults } from '#contracts/api-results.ts'
/*
 * PROJ-815: backfillWikiLinks batches reads/writes, skips trashed pages, and is
 * incremental/resumable via a cursor + page budget, with an updatedSince scope filter.
 */
import { asciiCaseInsensitiveSource } from '#contracts/ascii-case.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect, runIndexedInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'

const SELECT_PATTERN = new RegExp(`^${asciiCaseInsensitiveSource('select')}`, 'u')

const insertPage = async function insertPage(
  workspaceId: string,
  userId: string,
  fields: Readonly<{
    id?: string
    slug: string
    title: string
    content?: string
    updatedAt?: number
  }>,
): Promise<string> {
  const id = fields.id ?? (await runTestEffect(fixtureUuid))
  const now = currentEpochSeconds()
  await env.DB.prepare(
    `INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content, parent_id,
		   created_by_id, updated_by_id, created_at, updated_at, deleted_at)
		 VALUES (?, ?, NULL, ?, ?, ?, NULL, ?, ?, ?, ?, NULL)`,
  )
    .bind(
      id,
      workspaceId,
      fields.slug,
      fields.title,
      fields.content ?? '',
      userId,
      userId,
      now,
      fields.updatedAt ?? now,
    )
    .run()
  return id
}

const backfill = async function backfill(
  token: string,
  slug: string,
  body?: Record<string, unknown>,
): Promise<{ processed: number; nextCursor?: { updatedAt: number; id: string } }> {
  const res = await fetchNativeApi('http://localhost/api/wiki/backfill-links', {
    body: JSON.stringify(body),
    headers: authHeaders(token, slug),
    method: 'POST',
  })

  expect(res.status).toBe(200)

  return readNativeJson(res, ApiResults.apiBackfillWikiLinks)
}

describe('covers PROJ-815: backfillWikiLinks batching, trash, cursor, updatedSince', () => {
  afterEach(() => vi.restoreAllMocks())

  test('skips trashed pages', async () => {
    const { workspace, user, token } = await seedFixture({ role: 'owner' })
    const targetId = await insertPage(workspace.id, user.id, { slug: 'target', title: 'Target' })
    const trashedId = await insertPage(workspace.id, user.id, {
      slug: 'trashed-linker',
      title: 'Trashed Linker',
      content: '[[Target]]',
    })
    await env.DB.prepare('UPDATE wiki_pages SET deleted_at = ? WHERE id = ?')
      .bind(currentEpochSeconds(), trashedId)
      .run()

    const result = await backfill(token, workspace.slug)

    // Only "target" — the trashed page is skipped
    expect(result.processed).toBe(1)
    expect(result).not.toHaveProperty('nextCursor')

    const rows = await env.DB.prepare('SELECT * FROM wiki_links WHERE source_page_id = ?').bind(trashedId).all()

    expect(rows.results).toHaveLength(0)

    // Sanity: the live page was still processed and produced no links of its own.
    const targetRows = await env.DB.prepare('SELECT * FROM wiki_links WHERE source_page_id = ?').bind(targetId).all()

    expect(targetRows.results).toHaveLength(0)
  })

  test('bounds D1 calls for 200 pages regardless of page count', async () => {
    const { workspace, user, token } = await seedFixture({ role: 'owner' })
    await insertPage(workspace.id, user.id, { slug: 'page-0', title: 'Page 0', content: '' })
    await runIndexedInOrder(199, async (previous): Promise<void> => {
      const index = previous + 1
      await insertPage(workspace.id, user.id, {
        slug: `page-${index}`,
        title: `Page ${index}`,
        content: `[[Page ${previous}]]`,
      })
    })

    const prepareSpy = vi.spyOn(env.DB, 'prepare')
    const batchSpy = vi.spyOn(env.DB, 'batch')

    const result = await backfill(token, workspace.slug, { pageBudget: 200 })
    const selects = prepareSpy.mock.calls.filter(([sql]) => SELECT_PATTERN.test(sql.trim()))
    const batchCount = batchSpy.mock.calls.length
    vi.restoreAllMocks()

    expect(result.processed).toBe(200)
    /*
     * One page-select query plus a handful of chunked title-resolution reads — not
     * one (or more) reads per page, which would scale to hundreds.
     * +2 constant: the PROJ-818 fold heal and the unhealed-title fallback query.
     */
    expect(selects.length).toBeLessThanOrEqual(12)
    /*
     * Every page's DELETE+INSERT lands in exactly one db.batch() round trip for the
     * whole chunk, not one batch per page.
     * one link-write batch, plus at most one PROJ-818 fold-heal batch (constant, not per page)
     */
    expect(batchCount).toBeLessThanOrEqual(2)
  })
})

describe('wiki link backfill pagination', () => {
  test('a cursor resumes where the previous call stopped', async () => {
    const { workspace, user, token } = await seedFixture({ role: 'owner' })
    const now = currentEpochSeconds()
    const ids: string[] = []
    await runIndexedInOrder(10, async (index): Promise<void> => {
      ids.push(
        await insertPage(workspace.id, user.id, {
          slug: `p${index}`,
          title: `P${index}`,
          updatedAt: now + index,
        }),
      )
    })

    const first = await backfill(token, workspace.slug, { pageBudget: 4 })

    expect(first.processed).toBe(4)

    assert.isDefined(first.nextCursor)

    const second = await backfill(token, workspace.slug, {
      pageBudget: 4,
      cursor: first.nextCursor,
    })

    expect(second.processed).toBe(4)

    assert.isDefined(second.nextCursor)

    const third = await backfill(token, workspace.slug, {
      pageBudget: 4,
      cursor: second.nextCursor,
    })

    expect(third.processed).toBe(2)
    expect(third).not.toHaveProperty('nextCursor')
  })

  test('updatedSince limits the scope to pages touched at/after that time', async () => {
    const { workspace, user, token } = await seedFixture({ role: 'owner' })
    const now = currentEpochSeconds()
    await insertPage(workspace.id, user.id, { slug: 'old', title: 'Old', updatedAt: now - 1000 })
    await insertPage(workspace.id, user.id, { slug: 'new', title: 'New', updatedAt: now })

    const result = await backfill(token, workspace.slug, { updatedSince: now - 10 })

    expect(result.processed).toBe(1)
  })
})
