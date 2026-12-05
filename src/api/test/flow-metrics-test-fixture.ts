import { Predicate } from 'effect'
import { expect } from 'vite-plus/test'

import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_OK } from '#contracts/http-status.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedProjectFixture, authHeaders } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { readNativeJson, IdResponse } from './response-json.ts'

const noReviewBounces = 0
const unreleasedTimestamp = 0

export const updateFlowTimestamps = async function updateFlowTimestamps(
  id: string,
  { readyAt, claimedAt, doneAt }: { readyAt?: number; claimedAt?: number; doneAt?: number },
): Promise<void> {
  await env.DB.prepare('UPDATE issues SET ready_at = ?, claimed_at = ?, done_at = ? WHERE id = ?')
    // oxlint-disable-next-line unicorn/no-null -- Missing transitions bind SQL NULL to ready_at, claimed_at and done_at independently.
    .bind(readyAt ?? null, claimedAt ?? null, doneAt ?? null, id)
    .run()
}

export const updateReviewFields = async function updateReviewFields(
  id: string,
  { inReviewAt, reviewBounceCount }: { inReviewAt?: number; reviewBounceCount?: number },
): Promise<void> {
  await env.DB.prepare('UPDATE issues SET in_review_at = ?, review_bounce_count = ? WHERE id = ?')
    // oxlint-disable-next-line unicorn/no-null -- A never-reviewed issue has SQL NULL in in_review_at.
    .bind(inReviewAt ?? null, reviewBounceCount ?? noReviewBounces, id)
    .run()
}

export const seedFlowMetricsFixture = async function seedFlowMetricsFixture(): Promise<{
  projectId: string
  workspaceId: string
  userId: string
  slug: string
  token: string
  stampFlowTimestamps: typeof updateFlowTimestamps
  stampReviewFields: typeof updateReviewFields
  registerAgent: () => Promise<string>
  claim: (issueId: string, agentId: string) => Promise<void>
  getFlowMetrics: () => Promise<typeof ApiResults.apiGetFlowMetrics.Type>
  stampLease: (id: string, issueId: string, period: { claimedAt: number; releasedAt?: number }) => Promise<void>
}> {
  const { projectId, slug, token, userId, workspaceId } = await seedProjectFixture({ role: 'owner' })

  const registerAgent = async function registerAgent(): Promise<string> {
    const res = await fetchNativeApi('http://localhost/api/agents', {
      body: JSON.stringify({ name: 'flow-metrics-test-agent' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const session = await readNativeJson(res, IdResponse)
    return session.id
  }

  const claim = async function claim(issueId: string, agentId: string): Promise<void> {
    await fetchNativeApi(`http://localhost/api/issues/${issueId}/claim`, {
      body: JSON.stringify({ agentId }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
  }

  const getFlowMetrics = async function getFlowMetrics(): Promise<typeof ApiResults.apiGetFlowMetrics.Type> {
    const res = await fetchNativeApi(`http://localhost/api/projects/${projectId}/flow-metrics`, {
      headers: authHeaders(token, slug),
    })
    expect(res.status).toBe(HTTP_OK)
    const result = await readNativeJson(res, ApiResults.apiGetFlowMetrics)
    return result
  }

  const stampLease = async function stampLease(
    id: string,
    issueId: string,
    { claimedAt, releasedAt }: { claimedAt: number; releasedAt?: number },
  ): Promise<void> {
    const now = currentEpochSeconds()
    await env.DB.prepare(
      `INSERT INTO agent_sessions
			   (id, workspace_id, issue_id, token_id, name, kind, status, started_at, last_heartbeat_at, ended_at)
			 VALUES (?, ?, ?, NULL, 'lease-test-agent', 'agent', 'ended', ?, ?, ?)`,
    )
      .bind(id, workspaceId, issueId, now, now, now)
      .run()
    await env.DB.prepare(
      `INSERT INTO issue_leases (id, workspace_id, issue_id, agent_session_id, claimed_at, released_at, release_reason)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        await runTestEffect(fixtureUuid),
        workspaceId,
        issueId,
        id,
        claimedAt,
        // oxlint-disable-next-line unicorn/no-null -- An open lease stores SQL NULL for its release timestamp.
        releasedAt ?? null,
        // oxlint-disable-next-line unicorn/no-null -- The seeded lease has no release reason until its nonzero release timestamp.
        Predicate.isNotNullish(releasedAt) && releasedAt !== unreleasedTimestamp ? 'released' : null,
      )
      .run()
  }

  return {
    claim,
    getFlowMetrics,
    projectId,
    registerAgent,
    slug,
    stampFlowTimestamps: updateFlowTimestamps,
    stampLease,
    stampReviewFields: updateReviewFields,
    token,
    userId,
    workspaceId,
  }
}
