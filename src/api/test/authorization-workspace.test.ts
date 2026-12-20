import { assert, describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import {
  authHeaders,
  seedFixture,
  seedMember,
  seedToken,
  seedUser,
  seedWorkspace,
  seedWorkspaceRoles,
} from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { IdResponse, readNativeJson } from './response-json.ts'

type WorkspaceAuthorizationFixture = Readonly<{
  memberEmail: string
  memberHeaders: Record<string, string>
  ownerEmail: string
  ownerHeaders: Record<string, string>
  slug: string
  viewerHeaders: Record<string, string>
  workspaceId: string
}>

const seedWorkspaceAuthorizationFixture =
  async function seedWorkspaceAuthorizationFixture(): Promise<WorkspaceAuthorizationFixture> {
    const { workspace, owner, member, viewer } = await seedWorkspaceRoles()
    const { id: workspaceId, slug } = workspace
    const ownerEmail = owner.user.email
    const memberEmail = member.user.email
    const ownerHeaders = authHeaders(owner.token, slug)
    const memberHeaders = authHeaders(member.token, slug)
    const viewerHeaders = authHeaders(viewer.token, slug)
    return { memberEmail, memberHeaders, ownerEmail, ownerHeaders, slug, viewerHeaders, workspaceId }
  }

const asHuman = async function asHuman<T>(email: string, fn: () => Promise<T>): Promise<T> {
  const prev = env.DEV_USER_EMAIL
  env.DEV_USER_EMAIL = email
  try {
    return await fn()
  } finally {
    env.DEV_USER_EMAIL = prev
  }
}

const humanHeaders = (slug: string): { 'X-Workspace-Slug': string; 'Content-Type': string } => ({
  'X-Workspace-Slug': slug,
  'Content-Type': 'application/json',
})

const mintWorkspaceToken = async (
  slug: string,
  email: string,
  { name, scopes }: Readonly<{ name: string; scopes: string[] }>,
): Promise<Response> =>
  asHuman(email, async () =>
    fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/tokens`,
      requestOptionsWithBody('POST', humanHeaders(slug), JSON.stringify({ name, scopes })),
    ),
  )

const revokeWorkspaceToken = async (slug: string, email: string, id: string): Promise<Response> =>
  asHuman(email, async () =>
    fetchNativeApi(`http://localhost/api/workspaces/${slug}/tokens/${id}`, {
      headers: humanHeaders(slug),
      method: 'DELETE',
    }),
  )

describe('covers PROJ-78: Workspace routes – non-owner blocked, owner allowed — workspace rename and member invitations', () => {
  // PATCH /:slug — owner-only rename

  test('member cannot PATCH /api/workspaces/:slug', async () => {
    const { memberHeaders, slug } = await seedWorkspaceAuthorizationFixture()
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}`,
      requestOptionsWithBody('PATCH', memberHeaders, JSON.stringify({ name: 'Renamed' })),
    )

    expect(res.status).toBe(403)
  })

  test('viewer cannot PATCH /api/workspaces/:slug', async () => {
    const { slug, viewerHeaders } = await seedWorkspaceAuthorizationFixture()
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}`,
      requestOptionsWithBody('PATCH', viewerHeaders, JSON.stringify({ name: 'Renamed' })),
    )

    expect(res.status).toBe(403)
  })

  test('owner CAN PATCH /api/workspaces/:slug', async () => {
    const { ownerHeaders, slug } = await seedWorkspaceAuthorizationFixture()
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}`,
      requestOptionsWithBody('PATCH', ownerHeaders, JSON.stringify({ name: 'Renamed By Owner' })),
    )

    expect(res.status).toBe(200)
  })

  // POST /:slug/members — owner-only invite

  test('member cannot POST /api/workspaces/:slug/members (invite)', async () => {
    const { memberHeaders, slug } = await seedWorkspaceAuthorizationFixture()
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/members`,
      requestOptionsWithBody('POST', memberHeaders, JSON.stringify({ email: 'newbie@example.com', role: 'viewer' })),
    )

    expect(res.status).toBe(403)
  })

  test('owner CAN POST /api/workspaces/:slug/members', async () => {
    const { ownerHeaders, slug } = await seedWorkspaceAuthorizationFixture()
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/members`,
      requestOptionsWithBody('POST', ownerHeaders, JSON.stringify({ email: 'newbie@example.com', role: 'viewer' })),
    )

    expect(res.status).toBe(201)
  })
})

describe('covers PROJ-78: Workspace routes – non-owner blocked, owner allowed — membership removal and role changes', () => {
  // DELETE /:slug/members/:userId — owner-only remove

  test('member cannot DELETE /api/workspaces/:slug/members/:userId', async () => {
    const { memberHeaders, ownerHeaders, slug } = await seedWorkspaceAuthorizationFixture()
    // Invite someone first so there is a target to remove
    await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/members`,
      requestOptionsWithBody('POST', ownerHeaders, JSON.stringify({ email: 'target@example.com', role: 'viewer' })),
    )
    const target = await env.DB.prepare('SELECT id FROM users WHERE email = ?')
      .bind('target@example.com')
      .first<{ id: string }>()

    assert.exists(target)
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/members/${target.id}`, {
      headers: memberHeaders,
      method: 'DELETE',
    })

    expect(res.status).toBe(403)
  })

  test('owner CAN DELETE /api/workspaces/:slug/members/:userId', async () => {
    const { ownerHeaders, slug } = await seedWorkspaceAuthorizationFixture()
    await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/members`,
      requestOptionsWithBody('POST', ownerHeaders, JSON.stringify({ email: 'removal@example.com', role: 'viewer' })),
    )
    const target = await env.DB.prepare('SELECT id FROM users WHERE email = ?')
      .bind('removal@example.com')
      .first<{ id: string }>()

    assert.exists(target)
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/members/${target.id}`, {
      headers: ownerHeaders,
      method: 'DELETE',
    })

    expect(res.status).toBe(200)
  })

  // PATCH /:slug/members/:userId — owner-only role-change

  test('member cannot PATCH /api/workspaces/:slug/members/:userId (role-change)', async () => {
    const { memberHeaders, slug, workspaceId } = await seedWorkspaceAuthorizationFixture()
    // The viewerUser fixture is already in the workspace from seedWorkspaceRoles
    const viewerRow = await env.DB.prepare(
      "SELECT user_id FROM workspace_members WHERE workspace_id = ? AND role = 'viewer'",
    )
      .bind(workspaceId)
      .first<{ user_id: string }>()

    assert.exists(viewerRow)
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/members/${viewerRow.user_id}`,
      requestOptionsWithBody('PATCH', memberHeaders, JSON.stringify({ role: 'member' })),
    )

    expect(res.status).toBe(403)
  })

  test('owner CAN PATCH /api/workspaces/:slug/members/:userId', async () => {
    const { ownerHeaders, slug, workspaceId } = await seedWorkspaceAuthorizationFixture()
    const viewerRow = await env.DB.prepare(
      "SELECT user_id FROM workspace_members WHERE workspace_id = ? AND role = 'viewer'",
    )
      .bind(workspaceId)
      .first<{ user_id: string }>()

    assert.exists(viewerRow)
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/members/${viewerRow.user_id}`,
      requestOptionsWithBody('PATCH', ownerHeaders, JSON.stringify({ role: 'member' })),
    )

    expect(res.status).toBe(200)
  })
})

describe('covers PROJ-78: Workspace routes – non-owner blocked, owner allowed — workspace token management', () => {
  // GET /:slug/tokens — admin/owner only

  test('member cannot GET /api/workspaces/:slug/tokens', async () => {
    const { memberHeaders, slug } = await seedWorkspaceAuthorizationFixture()
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/tokens`, {
      headers: memberHeaders,
    })

    expect(res.status).toBe(403)
  })

  test('viewer cannot GET /api/workspaces/:slug/tokens', async () => {
    const { slug, viewerHeaders } = await seedWorkspaceAuthorizationFixture()
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/tokens`, {
      headers: viewerHeaders,
    })

    expect(res.status).toBe(403)
  })

  test('owner CAN GET /api/workspaces/:slug/tokens', async () => {
    const { ownerHeaders, slug } = await seedWorkspaceAuthorizationFixture()
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/tokens`, {
      headers: ownerHeaders,
    })

    expect(res.status).toBe(200)
  })

  /*
   * POST/DELETE /:slug/tokens — admin/owner only, and (PROJ-917) only from a human
   * session: the dev bypass here. Bearer-token refusal is covered in
   * workspace-tokens.test.ts.
   */

  test('member cannot POST /api/workspaces/:slug/tokens', async () => {
    const { memberEmail, slug } = await seedWorkspaceAuthorizationFixture()
    const res = await mintWorkspaceToken(slug, memberEmail, { name: 'my-token', scopes: ['read'] })

    expect(res.status).toBe(403)
  })

  test('owner CAN POST /api/workspaces/:slug/tokens', async () => {
    const { ownerEmail, slug } = await seedWorkspaceAuthorizationFixture()
    const res = await mintWorkspaceToken(slug, ownerEmail, { name: 'my-token', scopes: ['read', 'write'] })

    expect(res.status).toBe(201)

    const body = await readNativeJson(res, Schema.Struct({ id: Schema.String, token: Schema.String }))

    expect(isNonEmptyText(body.token)).toBe(true)
    expect(isNonEmptyText(body.id)).toBe(true)
  })

  test('member cannot DELETE /api/workspaces/:slug/tokens/:id', async () => {
    const { memberEmail, ownerEmail, slug } = await seedWorkspaceAuthorizationFixture()
    const response = await mintWorkspaceToken(slug, ownerEmail, { name: 'to-revoke', scopes: ['read'] })
    const { id } = await readNativeJson(response, IdResponse)
    const res = await revokeWorkspaceToken(slug, memberEmail, id)

    expect(res.status).toBe(403)
  })

  test('owner CAN DELETE /api/workspaces/:slug/tokens/:id', async () => {
    const { ownerEmail, slug } = await seedWorkspaceAuthorizationFixture()
    const response = await mintWorkspaceToken(slug, ownerEmail, { name: 'revocable', scopes: ['read'] })
    const { id } = await readNativeJson(response, IdResponse)
    const res = await revokeWorkspaceToken(slug, ownerEmail, id)

    expect(res.status).toBe(200)
  })
})

// ---------------------------------------------------------------------------
// PROJ-78d: Restricted scope token scaffolding
// ---------------------------------------------------------------------------

describe('covers PROJ-78: seedToken scopes parameter', () => {
  test("seedToken defaults to ['*'] scopes", async () => {
    const fixture = await seedFixture()
    const row = await env.DB.prepare('SELECT scopes FROM api_tokens WHERE workspace_id = ? AND user_id = ?')
      .bind(fixture.workspace.id, fixture.user.id)
      .first<{ scopes: string }>()
    assert.exists(row)

    expect(JSON.parse(row.scopes)).toStrictEqual(['*'])
  })

  test('seedToken persists explicit scopes for future scope-enforcement tests', async () => {
    const wsUuid = await runTestEffect(fixtureUuid)
    const ws = await seedWorkspace(`ws-scopes-${wsUuid.slice(0, 8)}`)
    const userUuid = await runTestEffect(fixtureUuid)
    const user = await seedUser(`scope-user-${userUuid.slice(0, 8)}@example.com`)
    await seedMember(ws.id, user.id, 'member')

    // Seed a read-only token (scopes enforcement is not yet wired, but the value is stored)
    await seedToken(ws.id, user.id, { scopes: ['read'] })

    const row = await env.DB.prepare('SELECT scopes FROM api_tokens WHERE workspace_id = ? AND user_id = ?')
      .bind(ws.id, user.id)
      .first<{ scopes: string }>()
    assert.exists(row)

    expect(JSON.parse(row.scopes)).toStrictEqual(['read'])
  })

  test('seedToken persists expiresAt when provided', async () => {
    const wsUuid = await runTestEffect(fixtureUuid)
    const ws = await seedWorkspace(`ws-exp-${wsUuid.slice(0, 8)}`)
    const userUuid = await runTestEffect(fixtureUuid)
    const user = await seedUser(`exp-user-${userUuid.slice(0, 8)}@example.com`)
    await seedMember(ws.id, user.id, 'member')

    const expiresAt = currentEpochSeconds() + 3600
    await seedToken(ws.id, user.id, { expiresAt })

    const row = await env.DB.prepare('SELECT expires_at FROM api_tokens WHERE workspace_id = ? AND user_id = ?')
      .bind(ws.id, user.id)
      .first<{ expires_at: number }>()
    assert.exists(row)

    expect(row.expires_at).toBe(expiresAt)
  })
})
