import { describe, expect, test } from '@effect/vitest'
import { String } from 'effect'

import { currentEpochSeconds } from '#contracts/time.ts'
import m0028 from '#migrations/0028_downgrade_viewer_grants.sql?raw'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedMember, seedProject, seedUser, seedWorkspace } from './helpers.ts'

/*
 * PROJ-318: 0028 splits the 0027 all-projects backfill so a pre-existing workspace
 * viewer keeps a read-only grant instead of being silently promoted to member.
 */

const splitStatements = function splitStatements(sql: string): string[] {
  return sql
    .replaceAll(/--[^\n]*/gu, '')
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => String.isNonEmpty(statement))
}

const runMigration0028 = async function runMigration0028(): Promise<void> {
  await runInOrder(splitStatements(m0028), async (stmt): Promise<void> => {
    await env.DB.prepare(stmt).run()
  })
}

/*
 * Recreate the post-0027 backfill state for a fresh workspace: an 'all-projects'
 * group granting `member` on every project, enrolling both members and viewers.
 */
const seed0027Backfill = async function seed0027Backfill(): Promise<{
  ws: Awaited<ReturnType<typeof seedWorkspace>>
  memberGroupId: string
  viewersGroupId: string
  viewer: Awaited<ReturnType<typeof seedUser>>
  member: Awaited<ReturnType<typeof seedUser>>
}> {
  const ws = await seedWorkspace()
  const memberGroupId = `grp-allproj-${ws.id}`
  const pX = await seedProject(ws.id, 'X')
  const pY = await seedProject(ws.id, 'Y')
  const viewerId = await runTestEffect(fixtureUuid)
  const viewer = await seedUser(`v-${viewerId.slice(0, 8)}@example.com`)
  const memberId = await runTestEffect(fixtureUuid)
  const member = await seedUser(`m-${memberId.slice(0, 8)}@example.com`)
  await seedMember(ws.id, viewer.id, 'viewer')
  await seedMember(ws.id, member.id, 'member')

  const now = currentEpochSeconds()
  await env.DB.prepare(
    "INSERT INTO user_groups (id, workspace_id, name, description, created_at) VALUES (?, ?, 'all-projects', NULL, ?)",
  )
    .bind(memberGroupId, ws.id, now)
    .run()
  await runInOrder([pX, pY], async (project): Promise<void> => {
    await env.DB.prepare("INSERT INTO group_project_grants (group_id, project_id, role) VALUES (?, ?, 'member')")
      .bind(memberGroupId, project.id)
      .run()
  })
  await runInOrder([viewer, member], async (user): Promise<void> => {
    await env.DB.prepare('INSERT INTO user_group_members (group_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)')
      .bind(memberGroupId, user.id, user.id, now)
      .run()
  })
  return { ws, memberGroupId, viewersGroupId: `grp-allproj-viewers-${ws.id}`, viewer, member }
}

const memberCount = async function memberCount(groupId: string, userId: string): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM user_group_members WHERE group_id = ? AND user_id = ?')
    .bind(groupId, userId)
    .first<{ n: number }>()
  return row?.n ?? 0
}

type TestData = Readonly<{
  ctx: Awaited<ReturnType<typeof seed0027Backfill>>
}>

const seedTestData = async function seedTestData(): Promise<TestData> {
  const ctx = await seed0027Backfill()
  await runMigration0028()
  return { ctx }
}

describe('0028 viewer-preserving migration', () => {
  test('gives the viewer a read-only grant on the same projects', async () => {
    const { ctx } = await seedTestData()
    const grants = await env.DB.prepare('SELECT role FROM group_project_grants WHERE group_id = ?')
      .bind(ctx.viewersGroupId)
      .all<{ role: string }>()

    expect(grants.results).toHaveLength(2)
    expect(grants.results.every((result) => result.role === 'viewer')).toBe(true)
  })

  test('moves the viewer out of the member group into the read-only group', async () => {
    const { ctx } = await seedTestData()

    await expect(memberCount(ctx.viewersGroupId, ctx.viewer.id)).resolves.toBe(1)
    await expect(memberCount(ctx.memberGroupId, ctx.viewer.id)).resolves.toBe(0)
  })

  test('leaves the member untouched (member group, member grant)', async () => {
    const { ctx } = await seedTestData()

    await expect(memberCount(ctx.memberGroupId, ctx.member.id)).resolves.toBe(1)
    await expect(memberCount(ctx.viewersGroupId, ctx.member.id)).resolves.toBe(0)

    const memberGrants = await env.DB.prepare('SELECT DISTINCT role FROM group_project_grants WHERE group_id = ?')
      .bind(ctx.memberGroupId)
      .all<{ role: string }>()

    expect(memberGrants.results.map((result) => result.role)).toStrictEqual(['member'])
  })

  test('is idempotent — re-running changes nothing', async () => {
    const { ctx } = await seedTestData()
    await runMigration0028()

    await expect(memberCount(ctx.viewersGroupId, ctx.viewer.id)).resolves.toBe(1)
    await expect(memberCount(ctx.memberGroupId, ctx.viewer.id)).resolves.toBe(0)

    const grants = await env.DB.prepare('SELECT COUNT(*) AS n FROM group_project_grants WHERE group_id = ?')
      .bind(ctx.viewersGroupId)
      .first<{ n: number }>()

    expect(grants?.n).toBe(2)
  })

  test('creates no viewers group for a workspace that has no viewers', async () => {
    await seedTestData()
    const ws = await seedWorkspace()
    const groupId = `grp-allproj-${ws.id}`
    const project = await seedProject(ws.id, 'Z')
    const memberId = await runTestEffect(fixtureUuid)
    const member = await seedUser(`m2-${memberId.slice(0, 8)}@example.com`)
    await seedMember(ws.id, member.id, 'member')
    const now = currentEpochSeconds()
    await env.DB.prepare(
      "INSERT INTO user_groups (id, workspace_id, name, description, created_at) VALUES (?, ?, 'all-projects', NULL, ?)",
    )
      .bind(groupId, ws.id, now)
      .run()
    await env.DB.prepare("INSERT INTO group_project_grants (group_id, project_id, role) VALUES (?, ?, 'member')")
      .bind(groupId, project.id)
      .run()
    await env.DB.prepare('INSERT INTO user_group_members (group_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)')
      .bind(groupId, member.id, member.id, now)
      .run()

    await runMigration0028()

    const vg = await env.DB.prepare('SELECT COUNT(*) AS n FROM user_groups WHERE id = ?')
      .bind(`grp-allproj-viewers-${ws.id}`)
      .first<{ n: number }>()

    expect(vg?.n).toBe(0)
  })
})
