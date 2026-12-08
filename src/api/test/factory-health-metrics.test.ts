import { describe, test, expect } from '@effect/vitest'

import { ApiResults } from '#contracts/api-results.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedProjectFixture, seedIssue, authHeaders } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'

const seedFactoryHealthFixture = async function seedFactoryHealthFixture(): Promise<{
  projectId: string
  slug: string
  token: string
  userId: string
  workspaceId: string
  seedLease: (issueId: string, releaseReason: string | null, releasedAt: number | null) => Promise<void>
  seedFileClaim: (issueId: string, releaseReason: string | null, releasedAt: number | null) => Promise<void>
  seedGateRejection: (issueId: string, occurredAt: number) => Promise<void>
  seedWipCapDenial: (project: string, issueId: string, occurredAt: number) => Promise<void>
}> {
  const { projectId, slug, token, userId, workspaceId } = await seedProjectFixture({ role: 'owner' })

  /*
   * Bypasses the claim/release APIs so tests can place events at an arbitrary
   * timestamp, inside or outside the window under test.
   */
  const seedLease = async function seedLease(
    issueId: string,
    releaseReason: string | null,
    releasedAt: number | null,
  ): Promise<void> {
    const agentSessionId = await runTestEffect(fixtureUuid)
    const now = currentEpochSeconds()
    await env.DB.prepare(
      `INSERT INTO agent_sessions
			   (id, workspace_id, issue_id, token_id, name, kind, status, started_at, last_heartbeat_at, ended_at)
			 VALUES (?, ?, ?, NULL, 'seed-agent', 'agent', 'ended', ?, ?, ?)`,
    )
      .bind(agentSessionId, workspaceId, issueId, now, now, now)
      .run()
    await env.DB.prepare(
      `INSERT INTO issue_leases (id, workspace_id, issue_id, agent_session_id, claimed_at, released_at, release_reason)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(await runTestEffect(fixtureUuid), workspaceId, issueId, agentSessionId, now, releasedAt, releaseReason)
      .run()
  }

  const seedFileClaim = async function seedFileClaim(
    issueId: string,
    releaseReason: string | null,
    releasedAt: number | null,
  ): Promise<void> {
    const now = currentEpochSeconds()
    await env.DB.prepare(
      'INSERT INTO issue_file_claims (id, workspace_id, issue_id, agent_id, path, claimed_at, ' +
        'released_at, release_reason) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)',
    )
      .bind(
        await runTestEffect(fixtureUuid),
        workspaceId,
        issueId,
        `src/${await runTestEffect(fixtureUuid)}.ts`,
        now,
        releasedAt,
        releaseReason,
      )
      .run()
  }

  const seedGateRejection = async function seedGateRejection(issueId: string, occurredAt: number): Promise<void> {
    await env.DB.prepare(
      'INSERT INTO issue_gate_rejections (id, workspace_id, issue_id, occurred_at) VALUES (?, ?, ?, ?)',
    )
      .bind(await runTestEffect(fixtureUuid), workspaceId, issueId, occurredAt)
      .run()
  }

  const seedWipCapDenial = async function seedWipCapDenial(
    project: string,
    issueId: string,
    occurredAt: number,
  ): Promise<void> {
    await env.DB.prepare(
      'INSERT INTO wip_cap_denials (id, workspace_id, project_id, issue_id, agent_session_id, ' +
        'occurred_at) VALUES (?, ?, ?, ?, NULL, ?)',
    )
      .bind(await runTestEffect(fixtureUuid), workspaceId, project, issueId, occurredAt)
      .run()
  }

  return { projectId, seedFileClaim, seedGateRejection, seedLease, seedWipCapDenial, slug, token, userId, workspaceId }
}

const scenarios: [title: string, run: () => Promise<void>][] = [
  [
    'counts lease expiries, abandoned claims, and gate rejections within the window',
    async (): Promise<void> => {
      const {
        projectId,
        seedFileClaim,
        seedGateRejection,
        seedLease,
        seedWipCapDenial,
        slug,
        token,
        userId,
        workspaceId,
      } = await seedFactoryHealthFixture()
      const DAY = 86_400
      const now = currentEpochSeconds()
      const since = now - 3 * DAY
      const until = now

      const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Faulty' })

      const seedFaults = async (occurredAt: number): Promise<void> => {
        await seedLease(issue.id, 'expired', occurredAt)
        await seedFileClaim(issue.id, 'agent_ended', occurredAt)
        await seedGateRejection(issue.id, occurredAt)
        await seedWipCapDenial(projectId, issue.id, occurredAt)
      }
      await seedFaults(now - DAY)
      await seedFaults(now - 10 * DAY)
      /*
       * Right reason but not a fault (deliberate release / reclaim by another agent) —
       * excluded regardless of window.
       */
      await seedLease(issue.id, 'released', now - DAY)
      await seedLease(issue.id, 'agent_ended', now - DAY)
      await seedFileClaim(issue.id, 'released', now - DAY)
      await seedFileClaim(issue.id, 'overridden', now - DAY)

      const res = await fetchNativeApi(
        `http://localhost/api/projects/${projectId}/flow-metrics?since=${since}&until=${until}`,
        { headers: authHeaders(token, slug) },
      )

      expect(res.status).toBe(200)

      const metrics = await readNativeJson(res, ApiResults.apiGetFlowMetrics)

      expect(metrics.factoryHealth).toStrictEqual({
        abandonedClaims: 1,
        gateRejections: 1,
        leaseExpiries: 1,
        wipCapPressure: 1,
      })
    },
  ],

  [
    'scopes factory health counts to the requested project',
    async (): Promise<void> => {
      const { projectId, seedLease, seedWipCapDenial, slug, token, userId, workspaceId } =
        await seedFactoryHealthFixture()
      const now = currentEpochSeconds()
      const other = await seedProjectFixture({ role: 'owner' })

      const issue = await seedIssue(workspaceId, projectId, userId, { title: 'This project' })
      await seedLease(issue.id, 'expired', now)
      await seedWipCapDenial(projectId, issue.id, now)

      const otherIssue = await seedIssue(other.workspaceId, other.projectId, other.userId, {
        title: 'Other project',
      })
      await env.DB.prepare(
        `INSERT INTO agent_sessions
			   (id, workspace_id, issue_id, token_id, name, kind, status, started_at, last_heartbeat_at, ended_at)
			 VALUES (?, ?, ?, NULL, 'seed-agent', 'agent', 'ended', ?, ?, ?)`,
      )
        .bind(await runTestEffect(fixtureUuid), other.workspaceId, otherIssue.id, now, now, now)
        .run()
      await seedWipCapDenial(other.projectId, otherIssue.id, now)

      const res = await fetchNativeApi(
        `http://localhost/api/projects/${projectId}/flow-metrics?since=${now - 100}&until=${now + 100}`,
        { headers: authHeaders(token, slug) },
      )
      const metrics = await readNativeJson(res, ApiResults.apiGetFlowMetrics)

      expect(metrics.factoryHealth.leaseExpiries).toBe(1)
      expect(metrics.factoryHealth.wipCapPressure).toBe(1)
    },
  ],

  [
    'empty state: all counts are zero when nothing has faulted',
    async (): Promise<void> => {
      const { projectId, slug, token, userId, workspaceId } = await seedFactoryHealthFixture()
      const now = currentEpochSeconds()
      await seedIssue(workspaceId, projectId, userId, { title: 'Healthy' })

      const res = await fetchNativeApi(
        `http://localhost/api/projects/${projectId}/flow-metrics?since=${now - 86_400}&until=${now}`,
        { headers: authHeaders(token, slug) },
      )
      const metrics = await readNativeJson(res, ApiResults.apiGetFlowMetrics)

      expect(metrics.factoryHealth).toStrictEqual({
        abandonedClaims: 0,
        gateRejections: 0,
        leaseExpiries: 0,
        wipCapPressure: 0,
      })
    },
  ],
]

describe('factory health tiles (PROJ-334)', () => {
  test.for(scenarios)('%s', async ([, run]) => {
    expect.hasAssertions()

    await run()
  })
})
