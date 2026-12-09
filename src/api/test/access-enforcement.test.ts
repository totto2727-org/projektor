import { describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { visibleProjectIds } from '#commands/access.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedGroupGrant, seedIssue, seedProject, seedWorkspaceRoles } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { IdResponse, KeyListResponse, readNativeJson } from './response-json.ts'

/*
 * PROJ-311: group-based project access. Authorization lives entirely in projektor:
 * access is default-deny, granted per (project, role) through a group the user
 * belongs to. Workspace owner/admin bypass groups and see everything.
 */

const listProjects = async function listProjects(
  token: string,
  slug: string,
): Promise<{ status: number; body: { key: string }[] }> {
  const res = await fetchNativeApi('http://localhost/api/projects', {
    headers: authHeaders(token, slug),
  })
  const { status } = res
  const body = await readNativeJson(res, KeyListResponse)
  return { body, status }
}

const listIssues = async function listIssues(token: string, slug: string): Promise<{ items: { id: string }[] }> {
  const res = await fetchNativeApi('http://localhost/api/issues', {
    headers: authHeaders(token, slug),
  })
  const resShape = Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String })).pipe(Schema.mutable) })
  return readNativeJson(res, resShape)
}

describe('covers PROJ-311 group-based project access', () => {
  test("a new member with no groups sees an empty 'pending' state", async () => {
    const roles = await seedWorkspaceRoles()
    const { slug } = roles.workspace
    await seedProject(roles.workspace.id, 'HID')

    const projects = await listProjects(roles.member.token, slug)

    expect(projects.status).toBe(200)
    expect(projects.body).toHaveLength(0)

    const issues = await listIssues(roles.member.token, slug)

    expect(issues.items).toHaveLength(0)
  })

  test('owner and admin see every project regardless of groups', async () => {
    const roles = await seedWorkspaceRoles()
    const { slug } = roles.workspace
    await seedProject(roles.workspace.id, 'P1')
    await seedProject(roles.workspace.id, 'P2')

    const owned = await listProjects(roles.owner.token, slug)

    expect(owned.body.map((project) => project.key).toSorted()).toStrictEqual(['P1', 'P2'])
  })

  test('a grant makes exactly one project visible; others stay hidden', async () => {
    const roles = await seedWorkspaceRoles()
    const { slug } = roles.workspace
    const granted = await seedProject(roles.workspace.id, 'SEEN')
    await seedProject(roles.workspace.id, 'UNSEEN')
    await seedGroupGrant(roles.workspace.id, roles.member.user.id, granted.id, 'member')

    const projects = await listProjects(roles.member.token, slug)

    expect(projects.body.map((project) => project.key)).toStrictEqual(['SEEN'])
  })

  test('a direct fetch of an ungranted project or issue 404s (existence hidden)', async () => {
    const roles = await seedWorkspaceRoles()
    const { slug } = roles.workspace
    const project = await seedProject(roles.workspace.id, 'SECRET')
    const issue = await seedIssue(roles.workspace.id, project.id, roles.owner.user.id)

    const projRes = await fetchNativeApi(`http://localhost/api/projects/${project.id}`, {
      headers: authHeaders(roles.member.token, slug),
    })

    expect(projRes.status).toBe(404)

    const issueRes = await fetchNativeApi(`http://localhost/api/issues/${issue.id}`, {
      headers: authHeaders(roles.member.token, slug),
    })

    expect(issueRes.status).toBe(404)
  })

  test('granting then revoking flips visibility on the very next request', async () => {
    const roles = await seedWorkspaceRoles()
    const { slug } = roles.workspace
    const project = await seedProject(roles.workspace.id, 'TOGGLE')
    const { groupId } = await seedGroupGrant(roles.workspace.id, roles.member.user.id, project.id, 'member')

    const resolvedValue = await listProjects(roles.member.token, slug)

    expect(resolvedValue.body.map((selectedProject) => selectedProject.key)).toStrictEqual(['TOGGLE'])

    /*
     * Admin removes the member from the group; access is per-request, so the next
     * call reflects it immediately with no session state to invalidate.
     */
    const del = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/groups/${groupId}/members/${roles.member.user.id}`,
      { headers: authHeaders(roles.owner.token, slug), method: 'DELETE' },
    )

    expect(del.status).toBe(200)

    const result = await listProjects(roles.member.token, slug)

    expect(result.body).toHaveLength(0)
  })
})

describe('project grant roles and write access', () => {
  test('membership in two groups yields the strongest granted role', async () => {
    const roles = await seedWorkspaceRoles()
    const { slug } = roles.workspace
    const project = await seedProject(roles.workspace.id, 'MULTI')
    /*
     * A viewer grant and a member grant on the same project via two groups: the
     * effective role is the stronger one, so writes are allowed.
     */
    await seedGroupGrant(roles.workspace.id, roles.member.user.id, project.id, 'viewer')
    await seedGroupGrant(roles.workspace.id, roles.member.user.id, project.id, 'member')

    const res = await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.member.token, slug),
        JSON.stringify({ projectId: project.id, title: 'Written by member grant' }),
      ),
    )

    expect(res.status).toBe(201)
  })

  test('a viewer grant is read-only: the project is visible but writes are refused', async () => {
    const roles = await seedWorkspaceRoles()
    const { slug } = roles.workspace
    const project = await seedProject(roles.workspace.id, 'RO')
    await seedGroupGrant(roles.workspace.id, roles.member.user.id, project.id, 'viewer')

    // Visible in the list...
    const result = await listProjects(roles.member.token, slug)

    expect(result.body.map((selectedProject) => selectedProject.key)).toStrictEqual(['RO'])

    // ...but a write is a 403, not a 404 (existence is not hidden once granted).
    const res = await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.member.token, slug),
        JSON.stringify({ projectId: project.id, title: 'Should be refused' }),
      ),
    )

    expect(res.status).toBe(403)
  })

  test('a member grant allows creating and reading issues in that project', async () => {
    const roles = await seedWorkspaceRoles()
    const { slug } = roles.workspace
    const project = await seedProject(roles.workspace.id, 'WORK')
    await seedGroupGrant(roles.workspace.id, roles.member.user.id, project.id, 'member')

    const createRes = await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.member.token, slug),
        JSON.stringify({ projectId: project.id, title: 'Member task' }),
      ),
    )

    expect(createRes.status).toBe(201)

    const { id } = await readNativeJson(createRes, IdResponse)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(roles.member.token, slug),
    })

    expect(getRes.status).toBe(200)
  })
})

describe('visibleProjectIds helper', () => {
  test('returns every project for owner and admin', async () => {
    const roles = await seedWorkspaceRoles()
    const p1 = await seedProject(roles.workspace.id, 'P1')
    const p2 = await seedProject(roles.workspace.id, 'P2')

    const ownerCtx = {
      db: env.DB,
      kv: env.KV,
      r2: env.R2,
      workspaceId: roles.workspace.id,
      userId: roles.owner.user.id,
      role: 'owner' as const,
    }

    const ids = await runTestEffect(visibleProjectIds(ownerCtx))

    expect(ids.toSorted()).toStrictEqual([p1.id, p2.id].toSorted())

    const adminCtx = { ...ownerCtx, userId: roles.owner.user.id, role: 'admin' as const }
    const result = await runTestEffect(visibleProjectIds(adminCtx))

    expect(result.toSorted()).toStrictEqual([p1.id, p2.id].toSorted())
  })

  test('returns only granted projects for a non-admin member', async () => {
    const roles = await seedWorkspaceRoles()
    const granted = await seedProject(roles.workspace.id, 'SEEN')
    await seedProject(roles.workspace.id, 'HID')
    await seedGroupGrant(roles.workspace.id, roles.member.user.id, granted.id, 'member')

    const ctx = {
      db: env.DB,
      kv: env.KV,
      r2: env.R2,
      workspaceId: roles.workspace.id,
      userId: roles.member.user.id,
      role: 'member' as const,
    }

    const ids = await runTestEffect(visibleProjectIds(ctx))

    expect(ids).toStrictEqual([granted.id])
  })

  test('returns an empty list for a member with no grants', async () => {
    const roles = await seedWorkspaceRoles()
    await seedProject(roles.workspace.id, 'LONE')

    const ctx = {
      db: env.DB,
      kv: env.KV,
      r2: env.R2,
      workspaceId: roles.workspace.id,
      userId: roles.member.user.id,
      role: 'member' as const,
    }

    const ids = await runTestEffect(visibleProjectIds(ctx))

    expect(ids).toStrictEqual([])
  })
})
