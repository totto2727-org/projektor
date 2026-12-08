import { describe, test, expect } from '@effect/vitest'
import { Schema, String } from 'effect'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedFixture, authHeaders, seedWorkspace, seedUser, seedMember, seedToken, seedProject } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'

type WorkspaceDeletionFixture = Readonly<{
  ownerHeaders: Record<string, string>
  ownerToken: string
  slug: string
  workspaceId: string
}>

const seedWorkspaceDeletionFixture = async function seedWorkspaceDeletionFixture(): Promise<WorkspaceDeletionFixture> {
  const fixture = await seedFixture({ role: 'owner' })
  const workspaceId = fixture.workspace.id
  const { slug } = fixture.workspace
  const ownerToken = fixture.token
  const ownerHeaders = authHeaders(ownerToken, slug)
  return { ownerHeaders, ownerToken, slug, workspaceId }
}

describe('handles DELETE /api/workspaces/:slug (PROJ-96)', () => {
  test('owner can delete a workspace with no projects → 200 { ok: true }', async () => {
    const { ownerHeaders, slug } = await seedWorkspaceDeletionFixture()
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}`, {
      headers: ownerHeaders,
      method: 'DELETE',
    })

    expect(res.status).toBe(200)

    const body = await readNativeJson(res, Schema.Struct({ ok: Schema.Boolean }))

    expect(body.ok).toBe(true)
  })

  test('non-owner gets 403', async () => {
    await seedWorkspaceDeletionFixture()
    const ws = await seedWorkspace(`del-403-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`)
    const memberUser = await seedUser(`m-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`)
    await seedMember(ws.id, memberUser.id, 'member')
    const memberToken = await seedToken(ws.id, memberUser.id)
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${ws.slug}`, {
      headers: authHeaders(memberToken, ws.slug),
      method: 'DELETE',
    })

    expect(res.status).toBe(403)
  })

  test('deleting DEFAULT_WORKSPACE_SLUG → 400 ValidationError', async () => {
    await seedWorkspaceDeletionFixture()
    // The dev wrangler.toml sets DEFAULT_WORKSPACE_SLUG = "projektor"
    const defaultWs = await seedWorkspace('projektor')
    const ownerUser = await seedUser(`owner-def-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`)
    await seedMember(defaultWs.id, ownerUser.id, 'owner')
    const ownerTok = await seedToken(defaultWs.id, ownerUser.id)
    const res = await fetchNativeApi(`http://localhost/api/workspaces/projektor`, {
      headers: authHeaders(ownerTok, 'projektor'),
      method: 'DELETE',
    })

    expect(res.status).toBe(400)
  })

  test('workspace with projects → 409 ConflictError', async () => {
    const { ownerHeaders, slug, workspaceId } = await seedWorkspaceDeletionFixture()
    await seedProject(workspaceId)
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}`, {
      headers: ownerHeaders,
      method: 'DELETE',
    })

    expect(res.status).toBe(409)
  })

  test('covers URL slug mismatched with X-Workspace-Slug header → 404, neither workspace is deleted (PROJ-437)', async () => {
    const { ownerHeaders, slug } = await seedWorkspaceDeletionFixture()
    /*
     * Ctx.workspaceId (and thus the actual delete target) is resolved from the header,
     * not the URL. Naming a *different* workspace in the URL must not silently delete
     * the header's workspace, nor the URL's.
     */
    const other = await seedWorkspace(`del-437-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`)
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${other.slug}`, {
      method: 'DELETE',
      // X-Workspace-Slug: slug (the fixture workspace, not `other`)
      headers: ownerHeaders,
    })

    expect(res.status).toBe(404)

    const stillThere = await fetchNativeApi(`http://localhost/api/workspaces/${slug}`, {
      headers: ownerHeaders,
    })

    expect(stillThere.status).toBe(200)
  })
})

const tombstoneRow = async function tombstoneRow(
  workspaceId: string,
  userId: string,
): Promise<{ removed_at: number } | null> {
  return env.DB.prepare('SELECT removed_at FROM provisioning_removals WHERE workspace_id = ? AND user_id = ?')
    .bind(workspaceId, userId)
    .first<{ removed_at: number }>()
}

describe('member removal tombstone (PROJ-436)', () => {
  test('removing a member records a tombstone; re-inviting them clears it', async () => {
    const fixture = await seedFixture({ role: 'owner' })
    const memberUser = await seedUser(`m-436-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`)
    await seedMember(fixture.workspace.id, memberUser.id, 'member')
    const ownerHeaders = authHeaders(fixture.token, fixture.workspace.slug)

    const delRes = await fetchNativeApi(
      `http://localhost/api/workspaces/${fixture.workspace.slug}/members/${memberUser.id}`,
      { headers: ownerHeaders, method: 'DELETE' },
    )

    expect(delRes.status).toBe(200)
    await expect(tombstoneRow(fixture.workspace.id, memberUser.id)).resolves.not.toBeNull()

    const inviteRes = await fetchNativeApi(`http://localhost/api/workspaces/${fixture.workspace.slug}/members`, {
      body: JSON.stringify({ email: memberUser.email, role: 'member' }),
      headers: ownerHeaders,
      method: 'POST',
    })

    expect(inviteRes.status).toBe(201)
    await expect(tombstoneRow(fixture.workspace.id, memberUser.id)).resolves.toBeNull()
  })
})

describe('handles GET /api/workspaces/:slug (currentUserRole)', () => {
  test("returns members and the caller's own role for an owner", async () => {
    const fixture = await seedFixture({ role: 'owner' })
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${fixture.workspace.slug}`, {
      headers: authHeaders(fixture.token, fixture.workspace.slug),
    })

    expect(res.status).toBe(200)

    const body = await readNativeJson(
      res,
      Schema.Struct({ currentUserRole: Schema.String, members: Schema.Array(Schema.Unknown).pipe(Schema.mutable) }),
    )

    expect(body.currentUserRole).toBe('owner')
    expect(Array.isArray(body.members)).toBe(true)
  })

  test("reports the caller's role as viewer when they are a viewer", async () => {
    const fixture = await seedFixture({ role: 'viewer' })
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${fixture.workspace.slug}`, {
      headers: authHeaders(fixture.token, fixture.workspace.slug),
    })

    expect(res.status).toBe(200)

    const body = await readNativeJson(res, Schema.Struct({ currentUserRole: Schema.String }))

    expect(body.currentUserRole).toBe('viewer')
  })
})

type McpInfoFixture = Readonly<{
  memberHeaders: Record<string, string>
  memberToken: string
  slug: string
  workspaceId: string
}>

const seedMcpInfoFixture = async function seedMcpInfoFixture(): Promise<McpInfoFixture> {
  const fixture = await seedFixture({ role: 'member' })
  const workspaceId = fixture.workspace.id
  const { slug } = fixture.workspace
  const memberToken = fixture.token
  const memberHeaders = authHeaders(memberToken, slug)
  return { memberHeaders, memberToken, slug, workspaceId }
}

describe('handles GET /api/workspaces/:slug/mcp-info (PROJ-83)', () => {
  test('returns mcpUrl, workspaceId, workspaceSlug, mcpAddCommandTemplate', async () => {
    const { memberHeaders, slug, workspaceId } = await seedMcpInfoFixture()
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/mcp-info`, {
      headers: memberHeaders,
    })

    expect(res.status).toBe(200)

    const body = await readNativeJson(
      res,
      Schema.Struct({
        mcpAddCommandTemplate: Schema.String,
        mcpUrl: Schema.String,
        workspaceId: Schema.String,
        workspaceSlug: Schema.String,
      }),
    )

    expect(body).toMatchObject({ workspaceId, workspaceSlug: slug })
    expect(body.mcpUrl).toMatch(/\/mcp\//u)

    const expectedParts = ['claude mcp add', '{{TOKEN}}', slug]

    expect(expectedParts.filter((part) => !body.mcpAddCommandTemplate.includes(part))).toStrictEqual([])
  })

  test('mcpAddCommandTemplate puts flags before the name/url positionals (PROJ-620)', async () => {
    const { memberHeaders, slug } = await seedMcpInfoFixture()
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/mcp-info`, {
      headers: memberHeaders,
    })
    const body = await readNativeJson(
      res,
      Schema.Struct({ mcpAddCommandTemplate: Schema.String, mcpUrl: Schema.String }),
    )

    expect(body.mcpAddCommandTemplate).toBe(
      `claude mcp add --transport http ` +
        `--header "Authorization: Bearer {{TOKEN}}" ` +
        `--header "X-Workspace-Slug: ${slug}" ` +
        `projektor "${body.mcpUrl}"`,
    )
  })
})
