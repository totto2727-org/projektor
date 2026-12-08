import { beforeEach, describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { ApiResults } from '#contracts/api-results.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import {
  setupClaimFixture,
  claimFiles,
  listFileClaims,
  patchStatus,
  seedStaleAgentSession,
} from './file-claim-fixture.ts'
import type { FileClaimTestContext } from './file-claim-fixture.ts'
import { env } from './fixture-api.ts'
import { authHeaders, seedIssue, seedIssueFixture, seedProject } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { ItemsResponse, readNativeJson } from './response-json.ts'

/*
 * PROJ-928: moving an issue to done/cancelled releases its file claims (release_reason
 * "issue_closed") so a closed issue doesn't keep blocking the fleet on paths no one is
 * still working.
 */
describe('covers PROJ-928: issue close releases file claims', () => {
  beforeEach<FileClaimTestContext>(setupClaimFixture)

  test<FileClaimTestContext>('marking an issue done releases its file claims', async ({
    issueFixture: { issueId, slug, token, workspaceId },
  }) => {
    await claimFiles({ issueId, paths: ['src/done-releases.ts'] }, { slug, token })

    await expect(patchStatus({ slug, token }, issueId, 'done')).resolves.toHaveProperty('status', 200)

    const listRes = await listFileClaims({ path: 'src/done-releases.ts' }, { slug, token })
    const listBody = await readNativeJson(listRes, ItemsResponse)

    expect(listBody.items).toHaveLength(0)

    const row = await env.DB.prepare('SELECT release_reason FROM issue_file_claims WHERE path = ? AND workspace_id = ?')
      .bind('src/done-releases.ts', workspaceId)
      .first<{ release_reason: string }>()

    expect(row?.release_reason).toBe('issue_closed')
  })

  test<FileClaimTestContext>('marking an issue cancelled releases its file claims', async ({
    issueFixture: { issueId, slug, token },
  }) => {
    await claimFiles({ issueId, paths: ['src/cancelled-releases.ts'] }, { slug, token })

    await expect(patchStatus({ slug, token }, issueId, 'cancelled')).resolves.toHaveProperty('status', 200)

    const listRes = await listFileClaims({ path: 'src/cancelled-releases.ts' }, { slug, token })
    const listBody = await readNativeJson(listRes, ItemsResponse)

    expect(listBody.items).toHaveLength(0)
  })

  test<FileClaimTestContext>('a title-only update of an already-done issue does not re-release a new claim', async ({
    issueFixture: { issueId, slug, token },
  }) => {
    await expect(patchStatus({ slug, token }, issueId, 'done')).resolves.toHaveProperty('status', 200)

    /*
     * A fresh claim made after the issue is already done — a subsequent non-status
     * update must not sweep it up.
     */
    await claimFiles({ issueId, paths: ['src/after-done.ts'] }, { slug, token })

    const res = await fetchNativeApi(`http://localhost/api/issues/${issueId}`, {
      body: JSON.stringify({ title: 'Renamed' }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })

    expect(res.status).toBe(200)

    const listRes = await listFileClaims({ path: 'src/after-done.ts' }, { slug, token })
    const listBody = await readNativeJson(listRes, ItemsResponse)

    expect(listBody.items).toHaveLength(1)
  })
})

/*
 * PROJ-932: list_file_claims defaults to live entries only; projectId scopes to one
 * project (key or uuid); every item carries the linked issue's ref.
 */
describe('covers PROJ-932: projectId filter and issueRef', () => {
  beforeEach<FileClaimTestContext>(setupClaimFixture)

  // The default key from seedProject
  const projectKey = 'PROJ'

  test<FileClaimTestContext>("every item carries the issue's issueRef", async ({
    issueFixture: { issueId, slug, token },
  }) => {
    await claimFiles({ issueId, paths: ['src/ref-check.ts'] }, { slug, token })

    const issueRow = await env.DB.prepare('SELECT number FROM issues WHERE id = ?')
      .bind(issueId)
      .first<{ number: number }>()

    const listRes = await listFileClaims({ path: 'src/ref-check.ts' }, { slug, token })
    const bodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ issueRef: Schema.String })).pipe(Schema.mutable),
    })
    const body = await readNativeJson(listRes, bodyShape)

    expect(body.items).toHaveLength(1)
    expect(body.items[0].issueRef).toBe(`${projectKey}-${issueRow?.number}`)
  })

  /* The projectId filter must exclude a claim in a SECOND project in the SAME workspace, not just
   * a claim that happens to live in another workspace (which the plain visibility
   * filter would already have excluded, passing even with the filter absent). */
  test<FileClaimTestContext>("projectId filters to the granted project's claim, excluding a second same-workspace project's (by key and uuid)", async ({
    issueFixture: { issueId, projectId, slug, token, userId, workspaceId },
  }) => {
    const otherProject = await seedProject(workspaceId, 'OTHR')
    const otherIssue = await seedIssue(workspaceId, otherProject.id, userId, {
      title: 'Other project',
    })

    await claimFiles({ issueId, paths: ['src/in-project.ts'] }, { slug, token })
    await claimFiles({ issueId: otherIssue.id, paths: ['src/in-other.ts'] }, { slug, token })

    const byKey = await listFileClaims({ projectId: projectKey }, { slug, token })
    const keyedClaims = await readNativeJson(byKey, ApiResults.apiListFileClaims)
    const byKeyPaths = keyedClaims.items.map((item) => item.path)

    expect(byKeyPaths).toContain('src/in-project.ts')
    expect(byKeyPaths).not.toContain('src/in-other.ts')

    const byUuid = await listFileClaims({ projectId }, { slug, token })
    const uuidClaims = await readNativeJson(byUuid, ApiResults.apiListFileClaims)
    const byUuidPaths = uuidClaims.items.map((item) => item.path)

    expect(byUuidPaths).toContain('src/in-project.ts')
    expect(byUuidPaths).not.toContain('src/in-other.ts')
  })

  test<FileClaimTestContext>('covers REST parity: GET /api/file-claims accepts includeStale and projectId', async ({
    issueFixture: { issueId, slug, token },
  }) => {
    await claimFiles({ issueId, paths: ['src/rest-parity.ts'] }, { slug, token })

    const byKey = await listFileClaims({ projectId: projectKey }, { slug, token })
    const byKeyBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ path: Schema.String })).pipe(Schema.mutable),
    })
    const byKeyBody = await readNativeJson(byKey, byKeyBodyShape)

    expect(byKeyBody.items.map((item) => item.path)).toContain('src/rest-parity.ts')

    const stale = await listFileClaims({ includeStale: 'true' }, { slug, token })

    expect(stale.status).toBe(200)
  })
})

// PROJ-932: default listing excludes a stale-holder claim regardless of holder shape
// (agent-linked vs agentless); includeStale restores it. Both cases fail if the
// `if (!includeStale)` filter in listFileClaims is removed.
describe('covers PROJ-932: default excludes stale/expired claims; includeStale includes them', () => {
  beforeEach<FileClaimTestContext>(setupClaimFixture)

  test<FileClaimTestContext>('excludes an agent-linked claim whose session heartbeat is stale; includeStale:true includes it, flagged live:false', async ({
    issueFixture: { issueId, slug, token, workspaceId },
  }) => {
    const dead = await seedStaleAgentSession({ token, workspaceId })

    await expect(
      claimFiles({ issueId, agentId: dead, paths: ['src/stale-agent-932.ts'] }, { slug, token }),
    ).resolves.toHaveProperty('status', 201)

    const withoutFlag = await listFileClaims({ path: 'src/stale-agent-932.ts' }, { slug, token })
    const activeClaims = await readNativeJson(withoutFlag, ItemsResponse)

    expect(activeClaims.items).toHaveLength(0)

    const withFlag = await listFileClaims({ path: 'src/stale-agent-932.ts', includeStale: 'true' }, { slug, token })
    const withBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ live: Schema.Boolean })).pipe(Schema.mutable),
    })
    const withBody = await readNativeJson(withFlag, withBodyShape)

    expect(withBody.items).toHaveLength(1)
    expect(withBody.items[0].live).toBe(false)
  })

  test<FileClaimTestContext>('excludes an agentless claim past the file-claim TTL; includeStale:true includes it, flagged live:false', async ({
    issueFixture: { issueId, slug, token, workspaceId },
  }) => {
    await expect(
      claimFiles({ issueId, paths: ['src/expired-agentless-932.ts'] }, { slug, token }),
    ).resolves.toHaveProperty('status', 201)

    await env.DB.prepare('UPDATE issue_file_claims SET claimed_at = ? WHERE path = ? AND workspace_id = ?')
      .bind(
        // Past the default 24h TTL
        currentEpochSeconds() - (24 * 60 * 60 + 1),
        'src/expired-agentless-932.ts',
        workspaceId,
      )
      .run()

    const withoutFlag = await listFileClaims({ path: 'src/expired-agentless-932.ts' }, { slug, token })
    const activeClaims = await readNativeJson(withoutFlag, ItemsResponse)

    expect(activeClaims.items).toHaveLength(0)

    const withFlag = await listFileClaims(
      { path: 'src/expired-agentless-932.ts', includeStale: 'true' },
      { slug, token },
    )
    const withBodyShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ live: Schema.Boolean })).pipe(Schema.mutable),
    })
    const withBody = await readNativeJson(withFlag, withBodyShape)

    expect(withBody.items).toHaveLength(1)
    expect(withBody.items[0].live).toBe(false)
  })
})

/*
 * PROJ-932: a member without a group grant on a project must get an empty result for
 * that project's key or uuid — not just fewer results, none at all — proving the
 * projectId filter composes with (rather than bypasses) PROJ-316 visibility.
 */
describe('covers PROJ-932: list_file_claims projectId + visibility for a non-admin member', () => {
  test("a hidden project's key or uuid returns no claims", async () => {
    const { token, slug, workspaceId, userId } = await seedIssueFixture({ role: 'member' })
    const hidden = await seedProject(workspaceId, 'HIDN')
    // No group grant for `userId` on `hidden` — it stays invisible to them.
    const hiddenIssue = await seedIssue(workspaceId, hidden.id, userId, { title: 'Hidden' })

    const claimRes = await fetchNativeApi('http://localhost/api/file-claims', {
      body: JSON.stringify({ issueId: hiddenIssue.id, paths: ['hidden/secret.ts'] }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(claimRes.status).toBe(404)

    // Seed existing state directly. A member may not create a claim in a hidden project.
    await env.DB.prepare(`INSERT INTO issue_file_claims
      (id, workspace_id, issue_id, path, claimed_at)
      VALUES (?, ?, ?, 'hidden/secret.ts', ?)`)
      .bind(await runTestEffect(fixtureUuid), workspaceId, hiddenIssue.id, currentEpochSeconds())
      .run()

    const list = async function list(params: Record<string, string>): Promise<Response> {
      const qs = new URLSearchParams(params).toString()
      return fetchNativeApi(`http://localhost/api/file-claims?${qs}`, {
        headers: authHeaders(token, slug),
      })
    }

    const byKey = await list({ projectId: 'HIDN' })
    const keyedClaims = await readNativeJson(byKey, ItemsResponse)

    expect(keyedClaims.items).toHaveLength(0)

    const byUuid = await list({ projectId: hidden.id })
    const uuidClaims = await readNativeJson(byUuid, ItemsResponse)

    expect(uuidClaims.items).toHaveLength(0)
  })
})
