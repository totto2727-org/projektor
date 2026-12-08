import { assert, describe, expect, test } from '@effect/vitest'
import { Predicate, Schema } from 'effect'

import { env } from '#api/test/fixture-api.ts'
import { seedIssue, seedCustomFieldDef, seedCustomFieldValue, seedFixture } from '#api/test/helpers.ts'
import { seedTestData, callMcpTool, rankedIssues, rankedDetails } from '#api/test/mcp/endpoint-fixture.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { parseNativeMcpText, TitleListResponse, readNativeMcpResultText } from '#api/test/response-json.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { runIndexedInOrder } from '#tests/run-effect.ts'

import { seedScenarioFixture, reviewFieldsOf, seedPrioritizedMcpFixture } from './scenario-fixture.ts'

const completedAtOf = async function completedAtOf(id: string): Promise<number | null> {
  const row = await env.DB.prepare('SELECT completed_at FROM issues WHERE id = ?')
    .bind(id)
    .first<{ completed_at: number | null }>()
  assert.exists(row)
  return row.completed_at
}

const gateRejectionCountOf = async function gateRejectionCountOf(id: string): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) as n FROM issue_gate_rejections WHERE issue_id = ?')
    .bind(id)
    .first<{ n: number }>()
  return row?.n ?? 0
}

describe('issues API', () => {
  test('stamps completed_at when an issue enters a done status and clears it on exit (PROJ-212)', async () => {
    const { patch, projectId, userId, workspaceId } = await seedScenarioFixture()
    // 3 API requests (DB seed + 3 patch), under the rate-limit window.
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Will complete' })
    const { id } = issue

    await expect(completedAtOf(id)).resolves.toBeNull()

    await patch(id, {
      status: 'done',
      completionReport: { summary: 'Done', verification: 'pnpm test' },
    })
    const completed = await completedAtOf(id)

    expect(completed).toSatisfy(Predicate.isNumber)

    // Re-saving while still done keeps the original completion time.
    await patch(id, { priority: 'high' })

    await expect(completedAtOf(id)).resolves.toBe(completed)

    // Leaving done clears it.
    await patch(id, { status: 'in_progress' })

    await expect(completedAtOf(id)).resolves.toBeNull()
  })

  test('filters by completedAfter / completedBefore (PROJ-212)', async () => {
    const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
    // Seed + stamp completion via env.DB so only the 2 list calls hit the API.
    const older = await seedIssue(workspaceId, projectId, userId, { title: 'Completed long ago' })
    const recent = await seedIssue(workspaceId, projectId, userId, { title: 'Completed just now' })
    const now = currentEpochSeconds()
    await env.DB.prepare('UPDATE issues SET completed_at = ? WHERE id = ?')
      .bind(now - 10 * 86_400, older.id)
      .run()
    await env.DB.prepare('UPDATE issues SET completed_at = ? WHERE id = ?').bind(now, recent.id).run()

    // 1 day ago
    const cutoff = now - 86_400

    const before = await listIssues(`http://localhost/api/issues?completedBefore=${cutoff}`)

    expect((before.page.items as { title: string }[]).map((issue) => issue.title)).toStrictEqual(['Completed long ago'])

    const after = await listIssues(`http://localhost/api/issues?completedAfter=${cutoff}`)

    expect((after.page.items as { title: string }[]).map((issue) => issue.title)).toStrictEqual(['Completed just now'])
  })
})

describe('issues API (continued)', () => {
  test('filters by updatedAfter / updatedBefore (PROJ-212)', async () => {
    const { listIssues, projectId, userId, workspaceId } = await seedScenarioFixture()
    const now = currentEpochSeconds()
    const stale = await seedIssue(workspaceId, projectId, userId, { title: 'Edited long ago' })
    const fresh = await seedIssue(workspaceId, projectId, userId, { title: 'Edited just now' })
    await env.DB.prepare('UPDATE issues SET updated_at = ? WHERE id = ?')
      .bind(now - 10 * 86_400, stale.id)
      .run()
    await env.DB.prepare('UPDATE issues SET updated_at = ? WHERE id = ?').bind(now, fresh.id).run()

    const cutoff = now - 86_400

    const before = await listIssues(`http://localhost/api/issues?updatedBefore=${cutoff}`)

    expect((before.page.items as { title: string }[]).map((issue) => issue.title)).toStrictEqual(['Edited long ago'])

    const after = await listIssues(`http://localhost/api/issues?updatedAfter=${cutoff}`)

    expect((after.page.items as { title: string }[]).map((issue) => issue.title)).toStrictEqual(['Edited just now'])
  })

  // ─── PROJ-334: gate rejections (in_review -> in_progress specifically) ──────
  /*
   * Split into two tests (each gets a fresh token from beforeEach) — the test rate
   * limiter allows only RATE_LIMIT_API_MAX (5) requests per token per window, and
   * each case alone already needs 3 patches.
   */
  test('records a gate-rejection event for in_review -> in_progress', async () => {
    const { patch, projectId, userId, workspaceId } = await seedScenarioFixture()
    const rejected = await seedIssue(workspaceId, projectId, userId, { title: 'Sent back' })
    await patch(rejected.id, { status: 'in_progress' })
    await patch(rejected.id, { status: 'in_review' })
    await patch(rejected.id, { status: 'in_progress' })

    await expect(gateRejectionCountOf(rejected.id)).resolves.toBe(1)

    // The review_bounce_count metric still counts it (PROJ-328's aggregate is unchanged).
    const result = await reviewFieldsOf(rejected.id)

    expect(result.review_bounce_count).toBe(1)
  })

  test('does not record a gate-rejection event for in_review -> cancelled', async () => {
    const { patch, projectId, userId, workspaceId } = await seedScenarioFixture()
    const killed = await seedIssue(workspaceId, projectId, userId, { title: 'Killed in review' })
    await patch(killed.id, { status: 'in_progress' })
    await patch(killed.id, { status: 'in_review' })
    await patch(killed.id, { status: 'cancelled' })

    /*
     * Not a gate rejection — the issue was cancelled, not sent back for rework —
     * even though the aggregate reviewBounceCount still increments for it.
     */
    await expect(gateRejectionCountOf(killed.id)).resolves.toBe(0)

    const resolvedValue = await reviewFieldsOf(killed.id)

    expect(resolvedValue.review_bounce_count).toBe(1)
  })
})

describe('get_prioritized_issues MCP tool', () => {
  test('scores issues with story points correctly (smaller SP = higher score)', async () => {
    const { callPrioritized, projectId, userId, workspaceId } = await seedPrioritizedMcpFixture()
    const field = await seedCustomFieldDef(workspaceId, {
      key: 'story_points',
      label: 'Story Points',
      type: 'number',
    })
    const small = await seedIssue(workspaceId, projectId, userId, {
      priority: 'none',
      title: 'Small',
    })
    const large = await seedIssue(workspaceId, projectId, userId, {
      priority: 'none',
      title: 'Large',
    })
    await seedCustomFieldValue(small.id, field.id, '1')
    await seedCustomFieldValue(large.id, field.id, '8')

    const body = await callPrioritized({ includeNotReady: true })

    expect(body.error).toBeUndefined()

    const scoredIssue = Schema.Struct({ _score: Schema.Number, title: Schema.String })
    const data = parseNativeMcpText(
      readNativeMcpResultText(body.result),
      Schema.Struct({
        issues: Schema.Array(scoredIssue),
      }),
    )
    const smallRow = data.issues.find((issue) => issue.title === 'Small')
    const largeRow = data.issues.find((issue) => issue.title === 'Large')
    assert.exists(largeRow)
    assert.exists(smallRow)
    const { _score: smallScore } = smallRow
    const { _score: largeScore } = largeRow

    expect(smallScore).toBeGreaterThan(largeScore)
  })

  // ─── PROJ-253: definition-of-ready filtering ──────────────────────────────
  test('drops not-ready issues by default, and surfaces them with includeNotReady', async () => {
    const { callPrioritized, projectId, userId, workspaceId } = await seedPrioritizedMcpFixture()
    const ready = await seedIssue(workspaceId, projectId, userId, { title: 'Ready' })
    await env.DB.prepare('UPDATE issues SET body = ? WHERE id = ?')
      .bind(
        [
          '## Acceptance criteria',
          '- Does the thing',
          '',
          '## Scope',
          '`src/thing.ts`',
          '',
          '## Verification',
          '`pnpm test`',
        ].join('\n'),
        ready.id,
      )
      .run()
    await seedIssue(workspaceId, projectId, userId, { title: 'Not ready' })

    const defaultBody = await callPrioritized()
    const defaultParsed = parseNativeMcpText(
      readNativeMcpResultText(defaultBody.result),
      Schema.Struct({
        droppedNotReady: Schema.Number,
        issues: TitleListResponse,
      }),
    )
    const defaultTitles = defaultParsed.issues.map((issue) => issue.title)

    expect(defaultTitles).toContain('Ready')
    expect(defaultTitles).not.toContain('Not ready')
    // PROJ-291: dropped not-ready issues are surfaced as a count, not silently gone.
    expect(defaultParsed.droppedNotReady).toBeGreaterThanOrEqual(1)

    const groomingIssue = Schema.Struct({
      title: Schema.String,
      needsGrooming: Schema.optional(Schema.Boolean),
      missingCriteria: Schema.optional(Schema.Array(Schema.String)),
    })
    const withNotReady = await callPrioritized({ includeNotReady: true })
    const data = parseNativeMcpText(
      readNativeMcpResultText(withNotReady.result),
      Schema.Struct({
        issues: Schema.Array(groomingIssue),
      }),
    )
    const notReadyRow = data.issues.find((issue) => issue.title === 'Not ready')

    expect(notReadyRow?.missingCriteria).toStrictEqual(expect.arrayContaining(['acceptance criteria', 'scope/files']))

    const readyRow = data.issues.find((issue) => issue.title === 'Ready')

    expect([notReadyRow?.needsGrooming, readyRow?.needsGrooming]).toStrictEqual([true, undefined])
  })
})

describe('covers MCP endpoint', () => {
  test('get_prioritized_issues respects limit parameter', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const { user } = await seedFixture()
    await runIndexedInOrder(5, async (index): Promise<void> => {
      await seedIssue(workspaceId, projectId, user.id, { title: `Issue ${index}` })
    })

    const res = await callMcpTool(
      workspaceId,
      { arguments: { limit: 2, includeNotReady: true }, name: 'get_prioritized_issues' },
      headers,
    )
    const data = parseNativeMcpText(
      res.result.content[0].text,
      Schema.Struct({ issues: Schema.Array(Schema.Unknown).pipe(Schema.mutable) }),
    )

    expect(data.issues).toHaveLength(2)
  })

  test('get_prioritized_issues boosts issues with higher in-degree', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const { user } = await seedFixture()
    const target = await seedIssue(workspaceId, projectId, user.id, {
      priority: 'none',
      title: 'Target',
    })
    const blocker = await seedIssue(workspaceId, projectId, user.id, {
      priority: 'none',
      title: 'Blocker',
    })

    // Target is blocked by blocker → target gets in-degree 1
    await fetchNativeApi(
      `http://localhost/api/issues/${blocker.id}/links`,
      requestOptionsWithBody('POST', headers, JSON.stringify({ targetIssueId: target.id, type: 'blocks' })),
    )

    const res = await callMcpTool(
      workspaceId,
      { arguments: { includeNotReady: true }, name: 'get_prioritized_issues' },
      headers,
    )
    const data = parseNativeMcpText(res.result.content[0].text, rankedDetails)
    const targetRow = data.issues.find((issue) => issue.title === 'Target')
    const blockerRow = data.issues.find((issue) => issue.title === 'Blocker')

    expect(targetRow).toMatchObject({ _score_breakdown: { centrality: 1 } })
    expect(blockerRow).toMatchObject({ _score_breakdown: { centrality: 0 } })
  })

  test('get_prioritized_issues uses story points custom field in scoring', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const { user } = await seedFixture()
    const fieldDef = await seedCustomFieldDef(workspaceId, {
      key: 'story_points',
      label: 'Story Points',
      type: 'number',
    })
    const small = await seedIssue(workspaceId, projectId, user.id, {
      priority: 'none',
      title: 'Small (1pt)',
    })
    const large = await seedIssue(workspaceId, projectId, user.id, {
      priority: 'none',
      title: 'Large (8pt)',
    })
    await seedCustomFieldValue(small.id, fieldDef.id, '1')
    await seedCustomFieldValue(large.id, fieldDef.id, '8')

    const res = await callMcpTool(
      workspaceId,
      { arguments: { includeNotReady: true }, name: 'get_prioritized_issues' },
      headers,
    )
    const data = parseNativeMcpText(res.result.content[0].text, rankedIssues)
    const smallRow = data.issues.find((issue) => issue.title === 'Small (1pt)')
    const largeRow = data.issues.find((issue) => issue.title === 'Large (8pt)')
    // Smaller story points → higher score (1/sp is larger for small sp)
    assert.exists(largeRow)
    assert.exists(smallRow)
    const { _score: smallScore } = smallRow
    const { _score: largeScore } = largeRow

    expect(smallScore).toBeGreaterThan(largeScore)
  })
})
