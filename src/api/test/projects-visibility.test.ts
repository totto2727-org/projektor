import { Effect } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { updateIssue } from '#commands/issues.ts'
/*
 * PROJ-581: project visibility is default-deny (PROJ-311) for every non-admin member,
 * including a bare `viewer` and the anonymous PUBLIC_READ_ONLY viewer — the
 * cross-workspace list (GET /api/projects) and the single-workspace list (list_projects)
 * agree. The public viewer is placed in a "Public viewers" group, so publishing a
 * project to anonymous visitors is one explicit grant to that group.
 */
import { listProjects, listProjectsAcrossWorkspaces } from '#commands/projects.ts'
import { PUBLIC_VIEWERS_GROUP_NAME, provisionPublicViewer } from '#commands/provisioning.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestCrypto } from '#tests/run-crypto.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import type { Env } from '#types'

import { env } from './fixture-api.ts'
import { seedGroupGrant, seedIssue, seedMember, seedProject, seedUser, seedWorkspace } from './helpers.ts'

const fixtureSuffix = fixtureUuid.pipe(Effect.map((id) => id.slice(0, 8)))

const viewerCtx = function viewerCtx(workspaceId: string, userId: string): ServiceCtx {
  return { db: env.DB, kv: env.KV, r2: env.R2, workspaceId, userId, role: 'viewer' }
}

const ids = async function ids(pending: Effect.Effect<{ id: string }[], unknown>): Promise<string[]> {
  const projects = await runTestEffect(pending)
  return projects.map((project) => project.id).toSorted()
}

describe('covers PROJ-581: viewers see projects only through grants, consistently on both lists', () => {
  test('a bare viewer sees no projects in either list; a granted one sees exactly the granted project', async () => {
    const ws = await seedWorkspace(`ws-${await runTestEffect(fixtureSuffix)}`)
    const viewer = await seedUser(`v-${await runTestEffect(fixtureSuffix)}@example.com`)
    await seedMember(ws.id, viewer.id, 'viewer')
    const project = await seedProject(ws.id, 'AAA')
    await seedProject(ws.id, 'BBB')
    const ctx = viewerCtx(ws.id, viewer.id)

    await expect(ids(listProjects(ctx))).resolves.toStrictEqual([])
    await expect(ids(listProjectsAcrossWorkspaces(viewer.id, env.DB))).resolves.toStrictEqual([])

    await seedGroupGrant(ws.id, viewer.id, project.id, 'viewer')
    await expect(ids(listProjects(ctx))).resolves.toStrictEqual([project.id])
    await expect(ids(listProjectsAcrossWorkspaces(viewer.id, env.DB))).resolves.toStrictEqual([project.id])
  })

  test("the public viewer is put in the 'Public viewers' group; granting that group publishes a project", async () => {
    const slug = `pub-${await runTestEffect(fixtureSuffix)}`
    const ws = await seedWorkspace(slug)
    const pub = await seedUser(`public-${await runTestEffect(fixtureSuffix)}@projektor.local`)
    const published = await seedProject(ws.id, 'PUB')
    await seedProject(ws.id, 'PRV')
    await runTestEffect(provisionPublicViewer({ ...env, DEFAULT_WORKSPACE_SLUG: slug }, pub))

    const group = await env.DB.prepare(
      'SELECT g.id FROM user_groups g JOIN user_group_members m ON m.group_id = g.id WHERE g.workspace_id = ? AND g.name = ? AND m.user_id = ?',
    )
      .bind(ws.id, PUBLIC_VIEWERS_GROUP_NAME, pub.id)
      .first<{ id: string }>()
    expect(group).not.toBeNull()

    await expect(ids(listProjectsAcrossWorkspaces(pub.id, env.DB))).resolves.toStrictEqual([])
    await env.DB.prepare("INSERT INTO group_project_grants (group_id, project_id, role) VALUES (?, ?, 'viewer')")
      .bind(group?.id, published.id)
      .run()
    await expect(ids(listProjectsAcrossWorkspaces(pub.id, env.DB))).resolves.toStrictEqual([published.id])
    const publicViewer = viewerCtx(ws.id, pub.id)
    await expect(ids(listProjects(publicViewer))).resolves.toStrictEqual([published.id])
  })

  test("the public viewer can't write even when its group is granted `member`", async () => {
    const ws = await seedWorkspace(`pw-${await runTestEffect(fixtureSuffix)}`)
    const owner = await seedUser(`o-${await runTestEffect(fixtureSuffix)}@example.com`)
    const pub = await seedUser(`public-${await runTestEffect(fixtureSuffix)}@projektor.local`)
    await seedMember(ws.id, pub.id, 'viewer')
    const project = await seedProject(ws.id, 'PWR')
    await seedGroupGrant(ws.id, pub.id, project.id, 'member')
    const issue = await seedIssue(ws.id, project.id, owner.id, { title: 'Keep me' })
    const ctx: ServiceCtx = {
      ...viewerCtx(ws.id, pub.id),
      auth: { kind: 'human', method: 'public' },
    }
    await expect(runTestCrypto(updateIssue(ctx, issue.id, { title: 'defaced' }))).rejects.toThrow(
      /Insufficient permissions/u,
    )
    // A signed-in viewer with a member grant can still write (PROJ-311's documented model).
    const grantedViewer = viewerCtx(ws.id, pub.id)
    await expect(
      runTestCrypto(
        updateIssue({ ...grantedViewer, auth: { kind: 'human', method: 'access' } }, issue.id, {
          title: 'edited by a granted viewer',
        }),
      ),
    ).resolves.toStrictEqual({ ok: true })
  })

  test("adopts an existing 'Public viewers' group and stays idempotent across runs", async () => {
    const slug = `pa-${await runTestEffect(fixtureSuffix)}`
    const ws = await seedWorkspace(slug)
    const pub = await seedUser(`public-${await runTestEffect(fixtureSuffix)}@projektor.local`)
    const existing = await runTestEffect(fixtureUuid)
    await env.DB.prepare('INSERT INTO user_groups (id, workspace_id, name, created_at) VALUES (?, ?, ?, 0)')
      .bind(existing, ws.id, PUBLIC_VIEWERS_GROUP_NAME)
      .run()
    const scopedEnv = { ...env, DEFAULT_WORKSPACE_SLUG: slug } as Env
    await runTestEffect(provisionPublicViewer(scopedEnv, pub))
    // Force a second real run
    await env.KV.delete(`provisioned:${pub.id}:public-v2`)
    await runTestEffect(provisionPublicViewer(scopedEnv, pub))
    const rows = await env.DB.prepare(
      'SELECT g.id FROM user_groups g JOIN user_group_members m ON m.group_id = g.id WHERE g.workspace_id = ? AND m.user_id = ?',
    )
      .bind(ws.id, pub.id)
      .all<{ id: string }>()
    expect(rows.results.map((result) => result.id)).toStrictEqual([existing])
  })
})
