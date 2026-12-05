import { Schema, String, Predicate, Iterable } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

// PROJ-857: issue list pagination + query plans.
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedIssueFixture } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { ItemsResponse, readNativeJson } from './response-json.ts'

const readIssuePages = async function readIssuePages(
  testFixture: Awaited<ReturnType<typeof seedIssueFixture>>,
): Promise<{ seen: string[]; totals: (number | null)[] }> {
  const seen: string[] = []
  const totals: (number | null)[] = []
  const qs = new URLSearchParams({ projectId: testFixture.projectId, limit: '10' })
  do {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each request uses the nextCursor validated from the preceding response.
    const res = await fetchNativeApi(`http://localhost/api/issues?${qs}`, {
      headers: authHeaders(testFixture.token, testFixture.slug),
    })
    expect(res.status).toBe(200)
    const bodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ id: Schema.String })).pipe(Schema.mutable),
      nextCursor: Schema.Union([Schema.String, Schema.Null]),
      total: Schema.Union([Schema.Number, Schema.Null]),
    })
    // oxlint-disable-next-line eslint/no-await-in-loop -- Validate this page before choosing the next URL or stopping at the end.
    const body = await readNativeJson(res, bodyShape)
    totals.push(body.total)
    seen.push(...body.items.map((item) => item.id))
    if (Predicate.isNullish(body.nextCursor) || !String.isNonEmpty(body.nextCursor)) {
      break
    }
    qs.set('cursor', body.nextCursor)
  } while (totals.length < 10)

  return { seen, totals }
}

describe('covers PROJ-857: issue list cursor', () => {
  test('pages through 35 issues created in the same second with no gaps or duplicates', async () => {
    expect.hasAssertions()
    const testFixture = await seedIssueFixture()
    // The fixture issue plus 34 more, all stamped with the same created_at.
    const createdAt = currentEpochSeconds()
    await runInOrder(Iterable.range(2, 35), async (issueNumber): Promise<void> => {
      await env.DB.prepare(
        `INSERT INTO issues (id, workspace_id, project_id, number, title, status, priority, labels, created_by_id, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, 'todo', 'none', '[]', ?, ?, ?)`,
      )
        .bind(
          await runTestEffect(fixtureUuid),
          testFixture.workspaceId,
          testFixture.projectId,
          issueNumber,
          `same-second ${issueNumber}`,
          testFixture.userId,
          createdAt,
          createdAt,
        )
        .run()
    })
    await env.DB.prepare('UPDATE issues SET created_at = ? WHERE workspace_id = ?')
      .bind(createdAt, testFixture.workspaceId)
      .run()

    const { totals, seen } = await readIssuePages(testFixture)
    const [firstTotal, ...cursorTotals] = totals
    expect(firstTotal).toBe(35)
    Iterable.forEach(cursorTotals, (total) => {
      expect(total).toBeNull()
    })
    expect(seen).toHaveLength(35)
    expect(new Set(seen).size).toBe(35)
    expect(totals).toHaveLength(4)
  })

  test('still accepts a legacy numeric cursor', async () => {
    const testFixture = await seedIssueFixture()
    const res = await fetchNativeApi(
      `http://localhost/api/issues?projectId=${testFixture.projectId}&cursor=${currentEpochSeconds() + 60}`,
      { headers: authHeaders(testFixture.token, testFixture.slug) },
    )
    expect(res.status).toBe(200)
    const body = await readNativeJson(res, ItemsResponse)
    expect(body.items).toHaveLength(1)
  })
})

const plan = async function plan(query: string, ...binds: unknown[]): Promise<string> {
  const rows = await env.DB.prepare(`EXPLAIN QUERY PLAN ${query}`)
    .bind(...binds)
    .all<{ detail: string }>()
  return rows.results.map((result) => result.detail).join(' | ')
}

describe('covers PROJ-857: hot queries use an index (no table scan, no temp sort)', () => {
  test.each([
    [
      'project list',
      'SELECT id FROM issues WHERE workspace_id = ? AND project_id = ? ORDER BY created_at DESC, id DESC LIMIT 31',
      ['w', 'p'],
    ],
    [
      'workspace list',
      'SELECT id FROM issues WHERE workspace_id = ? ORDER BY created_at DESC, id DESC LIMIT 31',
      ['w'],
    ],
    [
      'issue by ref',
      'SELECT i.id FROM issues i JOIN projects p ON p.id = i.project_id WHERE p.workspace_id = ? AND p.key = ? AND i.number = ?',
      ['w', 'PROJ', 1],
    ],
  ])('%s', async (_name, sql, binds) => {
    const detail = await plan(sql, ...(binds as unknown[]))
    expect(detail).not.toMatch(/TEMP B-TREE/u)
    expect(detail).not.toMatch(/SCAN (?:i|issues|p|projects)\b/u)
  })
})
