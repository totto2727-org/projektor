import { describe, expect, test } from '@effect/vitest'

import { env } from './fixture-api.ts'
import { authHeaders, seedGroupGrant, seedIssue, seedProject, seedWorkspaceRoles } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { IdResponse, readNativeJson } from './response-json.ts'

/*
 * PROJ-311: role-guard tests grant the member a member-role and the viewer a
 * viewer-role on the project so both can see it — the assertions then verify the
 * viewer's writes are still refused (read-only), not merely hidden.
 */

const seedMemberSprintWithViewer = async function seedMemberSprintWithViewer(
  sprintName: string,
): Promise<{ id: string; roles: Awaited<ReturnType<typeof seedWorkspaceRoles>> }> {
  const roles = await seedWorkspaceRoles()
  const project = await seedProject(roles.workspace.id)
  await seedGroupGrant(roles.workspace.id, roles.member.user.id, project.id, 'member')
  await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, project.id, 'viewer')

  const createRes = await fetchNativeApi(
    'http://localhost/api/sprints',
    requestOptionsWithBody(
      'POST',
      authHeaders(roles.member.token, roles.workspace.slug),
      JSON.stringify({ projectId: project.id, name: sprintName }),
    ),
  )
  const { id } = await readNativeJson(createRes, IdResponse)

  return { roles, id }
}

describe('viewer sprint write permissions', () => {
  test('viewer cannot create a sprint (403)', async () => {
    const roles = await seedWorkspaceRoles()
    const project = await seedProject(roles.workspace.id)
    await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, project.id, 'viewer')

    const res = await fetchNativeApi(
      'http://localhost/api/sprints',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.viewer.token, roles.workspace.slug),
        JSON.stringify({ projectId: project.id, name: 'Viewer Sprint' }),
      ),
    )

    expect(res.status).toBe(403)
  })

  test('viewer cannot update a sprint (403)', async () => {
    const { roles, id } = await seedMemberSprintWithViewer('Member Sprint')

    const patchRes = await fetchNativeApi(
      `http://localhost/api/sprints/${id}`,
      requestOptionsWithBody(
        'PATCH',
        authHeaders(roles.viewer.token, roles.workspace.slug),
        JSON.stringify({ name: 'Hacked' }),
      ),
    )

    expect(patchRes.status).toBe(403)
  })

  test('viewer cannot delete a sprint (403)', async () => {
    const { roles, id } = await seedMemberSprintWithViewer('Member Sprint')

    const deleteRes = await fetchNativeApi(`http://localhost/api/sprints/${id}`, {
      headers: authHeaders(roles.viewer.token, roles.workspace.slug),
      method: 'DELETE',
    })

    expect(deleteRes.status).toBe(403)
  })

  test('viewer cannot complete a sprint (403)', async () => {
    const { roles, id } = await seedMemberSprintWithViewer('Sprint')
    await fetchNativeApi(
      `http://localhost/api/sprints/${id}`,
      requestOptionsWithBody(
        'PATCH',
        authHeaders(roles.member.token, roles.workspace.slug),
        JSON.stringify({ status: 'active' }),
      ),
    )

    const completeRes = await fetchNativeApi(`http://localhost/api/sprints/${id}/complete`, {
      headers: authHeaders(roles.viewer.token, roles.workspace.slug),
      method: 'POST',
    })

    expect(completeRes.status).toBe(403)
  })
})

describe('sprint move permissions', () => {
  test("covers PROJ-357: write access only on the sprint's project can't move an issue from an ungranted one", async () => {
    const roles = await seedWorkspaceRoles()
    const projectA = await seedProject(roles.workspace.id, 'PJA')
    const projectB = await seedProject(roles.workspace.id, 'PJB')
    // Member has write access to project A only — no grant at all on project B.
    await seedGroupGrant(roles.workspace.id, roles.member.user.id, projectA.id, 'member')

    const createRes = await fetchNativeApi(
      'http://localhost/api/sprints',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.member.token, roles.workspace.slug),
        JSON.stringify({ projectId: projectA.id, name: 'Sprint A' }),
      ),
    )

    expect(createRes.status).toBe(201)

    const { id: sprintId } = await readNativeJson(createRes, IdResponse)

    const foreignIssue = await seedIssue(roles.workspace.id, projectB.id, roles.owner.user.id, {
      title: 'Project B issue',
    })

    const moveRes = await fetchNativeApi(
      `http://localhost/api/sprints/${sprintId}/move-issues`,
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.member.token, roles.workspace.slug),
        JSON.stringify({ issueIds: [foreignIssue.id] }),
      ),
    )

    expect(moveRes.status).toBe(404)

    // The issue must be untouched — no partial mutation.
    const row = await env.DB.prepare('SELECT sprint_id FROM issues WHERE id = ?')
      .bind(foreignIssue.id)
      .first<{ sprint_id: string | null }>()

    expect(row?.sprint_id).toBeNull()
  })

  test('viewer cannot move issues to a sprint (403)', async () => {
    const roles = await seedWorkspaceRoles()
    const project = await seedProject(roles.workspace.id)
    await seedGroupGrant(roles.workspace.id, roles.member.user.id, project.id, 'member')
    await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, project.id, 'viewer')

    const createRes = await fetchNativeApi(
      'http://localhost/api/sprints',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.member.token, roles.workspace.slug),
        JSON.stringify({ projectId: project.id, name: 'Sprint' }),
      ),
    )
    const { id: sprintId } = await readNativeJson(createRes, IdResponse)

    const issue = await seedIssue(roles.workspace.id, project.id, roles.member.user.id)

    const moveRes = await fetchNativeApi(
      `http://localhost/api/sprints/${sprintId}/move-issues`,
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.viewer.token, roles.workspace.slug),
        JSON.stringify({ issueIds: [issue.id] }),
      ),
    )

    expect(moveRes.status).toBe(403)
  })
})
