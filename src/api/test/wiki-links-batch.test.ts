import { afterEach, describe, expect, test, vi } from '@effect/vitest'
import { Predicate } from 'effect'

/*
 * PROJ-858: saving a page resolves its slug links in a fixed number of queries,
 * not 1–3 per link, and produces the same wiki_links rows as before.
 */
import { asciiCaseInsensitiveSource } from '#contracts/ascii-case.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runIndexedInOrder, runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture } from './helpers.ts'
import { stringifyOrderedFields, fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { IdResponse, readNativeJson } from './response-json.ts'

const SELECT_PATTERN = new RegExp(`^${asciiCaseInsensitiveSource('select')}`, 'u')
const WIKI_LOOKUP_PATTERN = new RegExp(
  `${asciiCaseInsensitiveSource('from ')}"?${asciiCaseInsensitiveSource('wiki_')}(?:${asciiCaseInsensitiveSource('pages')}|${asciiCaseInsensitiveSource('redirects')})"?`,
  'u',
)

const seedLinkedPages = async function seedLinkedPages(
  workspaceId: string,
  userId: string,
): Promise<{ direct: string[]; redirected: string[] }> {
  const now = currentEpochSeconds()
  const preparePageInsert = ({
    id,
    slug,
    title,
    deletedAt,
  }: Readonly<{ id: string; slug: string; title: string; deletedAt?: number }>): D1PreparedStatement => {
    const deletedAtParams = Predicate.isNotNullish(deletedAt) ? [deletedAt] : []
    return env.DB.prepare(
      `INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content, parent_id,
				   created_by_id, updated_by_id, created_at, updated_at, deleted_at)
				 VALUES (?, ?, NULL, ?, ?, '', NULL, ?, ?, ?, ?, ${deletedAtParams.length ? '?' : 'NULL'})`,
    ).bind(id, workspaceId, slug, title, userId, userId, now, now, ...deletedAtParams)
  }

  // 80 pages linked by their current slug.
  const direct: string[] = []
  await runIndexedInOrder(80, async (index): Promise<void> => {
    const id = await runTestEffect(fixtureUuid)
    direct.push(id)
    await preparePageInsert({ id, slug: `direct-${index}`, title: `Direct ${index}` }).run()
  })
  // 40 pages linked by an old slug (redirect) — 5 of them trashed, so unresolved.
  const redirected: string[] = []
  await runIndexedInOrder(40, async (index): Promise<void> => {
    const id = await runTestEffect(fixtureUuid)
    redirected.push(id)
    await preparePageInsert({
      id,
      slug: `renamed-${index}`,
      title: `Renamed ${index}`,
      deletedAt: index < 5 ? now : undefined,
    }).run()
    await env.DB.prepare(
      'INSERT INTO wiki_redirects (id, workspace_id, old_slug, page_id, created_at) VALUES (?, ?, ?, ?, ?)',
    )
      .bind(await runTestEffect(fixtureUuid), workspaceId, `old-${index}`, id, now)
      .run()
  })

  return { direct, redirected }
}

describe('covers PROJ-858: batched slug link resolution on save', () => {
  afterEach(() => vi.restoreAllMocks())

  test('200 distinct slug links (direct, redirected, missing) resolve correctly in O(1) reads', async () => {
    const { workspace, user, token } = await seedFixture({ role: 'owner' })
    const { direct, redirected } = await seedLinkedPages(workspace.id, user.id)
    const links = [
      ...Array.from({ length: 80 }, (_value, index) => `[d${index}](/wiki/direct-${index})`),
      ...Array.from({ length: 40 }, (_value, index) => `[r${index}](/wiki/old-${index})`),
      ...Array.from({ length: 80 }, (_value, index) => `[m${index}](/wiki/missing-${index})`),
      // Duplicates must not create extra rows or queries
      ...Array.from({ length: 30 }, () => '[again](/wiki/direct-0)'),
    ]

    const sqls: string[] = []
    const orig = env.DB.prepare.bind(env.DB)
    vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => {
      sqls.push(sql)
      return orig(sql)
    })

    const requestOptions = requestOptionsWithBody(
      'POST',
      authHeaders(token, workspace.slug),
      stringifyOrderedFields([
        ['title', 'Hub'],
        ['content', links.join('\n')],
      ]),
    )
    const res = await fetchNativeApi('http://localhost/api/wiki', requestOptions)

    expect(res.status).toBe(201)

    vi.restoreAllMocks()

    /*
     * Every read of wiki_pages / wiki_redirects during the save — slug checks, parent
     * lookups and link resolution together. Per-link resolution made this ~300.
     */
    const wikiReads = sqls
      .filter((sql) => SELECT_PATTERN.test(sql.trim()))
      .filter((sql) => WIKI_LOOKUP_PATTERN.test(sql))

    expect(wikiReads.length).toBeLessThanOrEqual(12)

    const { id: hubId } = await readNativeJson(res, IdResponse)
    const rows = await env.DB.prepare('SELECT target_page_id, target_title FROM wiki_links WHERE source_page_id = ?')
      .bind(hubId)
      .all<{ target_page_id: string | null; target_title: string }>()
    const resolvedIds = new Set(
      rows.results.map((result) => result.target_page_id).filter((pageId) => Predicate.isNotNullish(pageId)),
    )
    const unresolved = rows.results.filter((result) => Predicate.isNullish(result.target_page_id))

    expect(resolvedIds).toStrictEqual(new Set([...direct, ...redirected.slice(5)]))
    // 80 missing slugs + 5 redirects whose page is trashed.
    expect(unresolved).toHaveLength(85)
    expect(rows.results).toHaveLength(80 + 35 + 85)
  })
})
