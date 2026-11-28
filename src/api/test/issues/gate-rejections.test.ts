import { describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { seedIssue } from '#api/test/helpers.ts'

import { seedScenarioFixture, reviewFieldsOf } from './scenario-fixture.ts'

const gateRejectionCountOf = async function gateRejectionCountOf(id: string): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) as n FROM issue_gate_rejections WHERE issue_id = ?')
    .bind(id)
    .first<{ n: number }>()
  return row?.n ?? 0
}

describe('issues API', () => {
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
