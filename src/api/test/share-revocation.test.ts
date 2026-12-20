import { assert, describe, expect, test } from '@effect/vitest'

import { currentEpochSeconds } from '#contracts/time.ts'

import { env } from './fixture-api.ts'
import type { FixtureId } from './helpers.ts'
import { authHeaders, seedFixture, seedGroupGrant, seedIssue, seedProject } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { TokenResponse, readNativeJson } from './response-json.ts'

const shareStatus = async function shareStatus(shareToken: string): Promise<number> {
  // The public share route is rate-limited too; these tests hit it several times.
  await resetRateLimits()
  const response = await fetchNativeApi(`http://localhost/api/share/${shareToken}`)
  return response.status
}

const sharedIssue = async function sharedIssue(
  workspaceRole: string,
  grant: 'none' | 'member',
): Promise<{
  shareToken: string
  workspaceId: FixtureId
  userId: FixtureId
  projectId: FixtureId
  issueId: FixtureId
  groupId: string | undefined
}> {
  const { workspace, user, token: fixtureToken } = await seedFixture({ role: workspaceRole })
  const project = await seedProject(workspace.id)
  const groupGrant = grant === 'member' ? await seedGroupGrant(workspace.id, user.id, project.id, 'member') : undefined
  const issue = await seedIssue(workspace.id, project.id, user.id, { title: 'Shared' })
  const res = await fetchNativeApi(`http://localhost/api/issues/${issue.id}/share`, {
    headers: authHeaders(fixtureToken, workspace.slug),
    method: 'POST',
  })

  expect(res.status).toBe(201)

  const { token: shareToken } = await readNativeJson(res, TokenResponse)
  return {
    shareToken,
    workspaceId: workspace.id,
    userId: user.id,
    projectId: project.id,
    issueId: issue.id,
    groupId: groupGrant?.groupId,
  }
}

/*
 * PROJ-794: a share link dies with its issue, its project's archival, or its
 * creator's access — checked every time the link is read.
 */
describe("covers PROJ-794: share links stop resolving when the issue or the creator's access goes", () => {
  test('404s once the issue is deleted', async () => {
    const sharedFixture = await sharedIssue('admin', 'none')

    await expect(shareStatus(sharedFixture.shareToken)).resolves.toBe(200)

    await env.DB.prepare('DELETE FROM issues WHERE id = ?').bind(sharedFixture.issueId).run()

    await expect(shareStatus(sharedFixture.shareToken)).resolves.toBe(404)
  })

  test("404s once the issue's project is archived", async () => {
    const sharedFixture = await sharedIssue('admin', 'none')

    await expect(shareStatus(sharedFixture.shareToken)).resolves.toBe(200)

    await env.DB.prepare('UPDATE projects SET archived_at = ? WHERE id = ?')
      .bind(currentEpochSeconds(), sharedFixture.projectId)
      .run()

    await expect(shareStatus(sharedFixture.shareToken)).resolves.toBe(404)
  })

  test("404s once the creator's project grant is revoked, and resolves again if restored", async () => {
    const sharedFixture = await sharedIssue('member', 'member')

    await expect(shareStatus(sharedFixture.shareToken)).resolves.toBe(200)

    const grant = await env.DB.prepare('SELECT role FROM group_project_grants WHERE group_id = ? AND project_id = ?')
      .bind(sharedFixture.groupId, sharedFixture.projectId)
      .first<{ role: string }>()
    await env.DB.prepare('DELETE FROM group_project_grants WHERE group_id = ? AND project_id = ?')
      .bind(sharedFixture.groupId, sharedFixture.projectId)
      .run()

    await expect(shareStatus(sharedFixture.shareToken)).resolves.toBe(404)

    await resetRateLimits()
    const apiResponse = await fetchNativeApi(`http://localhost/api/share/${sharedFixture.shareToken}/logo`)

    expect(apiResponse.status).toBe(404)

    assert.isNotNull(grant)
    await env.DB.prepare('INSERT INTO group_project_grants (group_id, project_id, role) VALUES (?, ?, ?)')
      .bind(sharedFixture.groupId, sharedFixture.projectId, grant.role)
      .run()

    await expect(shareStatus(sharedFixture.shareToken)).resolves.toBe(200)
  })

  test('404s once the creator is removed from the workspace', async () => {
    const sharedFixture = await sharedIssue('admin', 'none')

    await expect(shareStatus(sharedFixture.shareToken)).resolves.toBe(200)

    await env.DB.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
      .bind(sharedFixture.workspaceId, sharedFixture.userId)
      .run()

    await expect(shareStatus(sharedFixture.shareToken)).resolves.toBe(404)
  })
})
