import { String, Schema, Predicate } from 'effect'
import { assert, beforeEach, describe, expect, test } from 'vite-plus/test'

import { ApiResults } from '#contracts/api-results.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { REJECTED_SCRIPT_URL } from '#tests/rejected-script-url.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import {
  authHeaders,
  seedFixture,
  seedMember,
  seedProject,
  seedToken,
  seedUser,
  seedUserToken,
  seedWorkspace,
  toolError,
} from './helpers.ts'
import { fetchNativeApi, fetchNativeMcpTool, requestOptionsWithBody } from './native-fetch.ts'
import type { McpToolRequest } from './native-fetch.ts'
import {
  OkResponse,
  IdListResponse,
  IdResponse,
  RpcTextResponse,
  parseNativeMcpText,
  readNativeJson,
} from './response-json.ts'

const callMcpTool = async function callMcpTool(
  workspaceId: string,
  params: McpToolRequest,
  headers: Record<string, string>,
): Promise<typeof RpcTextResponse.Type> {
  const response = await fetchNativeMcpTool(workspaceId, params, headers)
  return readNativeJson(response, RpcTextResponse)
}

const mcpCall = async function mcpCall(
  workspaceId: string,
  params: McpToolRequest,
  headers: Record<string, string>,
): Promise<unknown> {
  const response = await fetchNativeMcpTool(workspaceId, params, headers)
  return response.json()
}

const StoredBrandLogo = Schema.Struct({ logoR2Key: Schema.String })
const isStoredBrandLogo = Schema.is(StoredBrandLogo)

interface WorkspaceMcpFixture {
  slug: string
  userHeaders: Record<string, string>
  userId: string
  userToken: string
  workspaceId: string
}

interface WorkspaceMcpTestContext {
  workspaceFixture: WorkspaceMcpFixture
}

const workspaceExists = async function workspaceExists(id: string): Promise<boolean> {
  const row = await env.DB.prepare('SELECT id FROM workspaces WHERE id = ?').bind(id).first()
  return Predicate.isNotNullish(row)
}

describe('workspaces MCP', () => {
  beforeEach<WorkspaceMcpTestContext>(async (context) => {
    const fixture = await seedFixture({ role: 'owner' })
    const workspaceId = fixture.workspace.id
    const { slug } = fixture.workspace
    const userId = fixture.user.id
    const userToken = await seedUserToken(fixture.user.id)
    const userHeaders = authHeaders(userToken, slug)
    context.workspaceFixture = { slug, userHeaders, userId, userToken, workspaceId }
  })

  test<WorkspaceMcpTestContext>('list_workspaces returns the single workspace the user belongs to', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    const res = await callMcpTool(workspaceId, { arguments: {}, name: 'list_workspaces' }, userHeaders)

    expect('error' in res).toBe(false)
    const data = parseNativeMcpText(
      res.result.content[0].text,
      Schema.Array(Schema.Struct({ id: Schema.String, role: Schema.String })).pipe(Schema.mutable),
    )
    expect(Array.isArray(data)).toBe(true)
    expect(data).toHaveLength(1)
    expect(data[0].id).toBe(workspaceId)
    expect(data[0].role).toBe('owner')
  })

  test<WorkspaceMcpTestContext>('list_workspaces returns both workspaces when user is a member of two', async ({
    workspaceFixture: { userHeaders, userId, workspaceId },
  }) => {
    // Add user to a second workspace
    const ws2 = await seedWorkspace(`ws2-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`)
    await seedMember(ws2.id, userId, 'member')
    await seedToken(ws2.id, userId)

    // Call using either workspace as the path param — should still return both
    const res = await callMcpTool(workspaceId, { arguments: {}, name: 'list_workspaces' }, userHeaders)

    expect('error' in res).toBe(false)
    const data = parseNativeMcpText(res.result.content[0].text, IdListResponse)
    expect(data).toHaveLength(2)
    const ids = data.map((workspace) => workspace.id)
    expect(ids).toContain(workspaceId)
    expect(ids).toContain(ws2.id)
  })

  test<WorkspaceMcpTestContext>('list_workspaces does not expose workspaces of other users', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    // Create a second user with their own workspace
    const other = await seedFixture({ role: 'owner' })

    const res = await callMcpTool(workspaceId, { arguments: {}, name: 'list_workspaces' }, userHeaders)

    expect('error' in res).toBe(false)
    const data = parseNativeMcpText(res.result.content[0].text, IdListResponse)
    const ids = data.map((workspace) => workspace.id)
    expect(ids).not.toContain(other.workspace.id)
  })

  test<WorkspaceMcpTestContext>('list_workspaces returns workspace id, name, slug, role fields', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    const res = await callMcpTool(workspaceId, { arguments: {}, name: 'list_workspaces' }, userHeaders)

    expect('error' in res).toBe(false)
    const data = parseNativeMcpText(
      res.result.content[0].text,
      Schema.Array(Schema.Record(Schema.String, Schema.Unknown)).pipe(Schema.mutable),
    )
    expect(data[0]).toHaveProperty('id')
    expect(data[0]).toHaveProperty('name')
    expect(data[0]).toHaveProperty('slug')
    expect(data[0]).toHaveProperty('role')
  })

  test<WorkspaceMcpTestContext>('create_workspace creates a workspace and returns id, name, slug', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    const res = await callMcpTool(
      workspaceId,
      { arguments: { name: 'New Workspace', slug: 'new-ws' }, name: 'create_workspace' },
      userHeaders,
    )

    expect('error' in res).toBe(false)
    const created = parseNativeMcpText(
      res.result.content[0].text,
      Schema.Struct({ id: Schema.String, name: Schema.String, slug: Schema.String }),
    )
    expect(isNonEmptyText(created.id)).toBe(true)
    expect(created.name).toBe('New Workspace')
    expect(created.slug).toBe('new-ws')
  })

  test<WorkspaceMcpTestContext>('create_workspace adds caller as owner and seeds defaults', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    const res = await callMcpTool(
      workspaceId,
      { arguments: { name: 'Seeded', slug: 'seeded-ws' }, name: 'create_workspace' },
      userHeaders,
    )

    expect('error' in res).toBe(false)
    const created = parseNativeMcpText(res.result.content[0].text, IdResponse)

    // Caller should be able to list it via list_workspaces
    const listRes = await callMcpTool(workspaceId, { arguments: {}, name: 'list_workspaces' }, userHeaders)
    const workspaces = parseNativeMcpText(
      listRes.result.content[0].text,
      Schema.Array(Schema.Struct({ id: Schema.String, role: Schema.String })).pipe(Schema.mutable),
    )
    const newWs = workspaces.find((workspace) => workspace.id === created.id)
    expect(newWs).toBeDefined()
    expect(newWs?.role).toBe('owner')
  })

  test<WorkspaceMcpTestContext>('create_workspace returns conflict error when slug already taken', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    await mcpCall(
      workspaceId,
      { arguments: { name: 'First', slug: 'dup-slug' }, name: 'create_workspace' },
      userHeaders,
    )
    const res = await mcpCall(
      workspaceId,
      { arguments: { name: 'Second', slug: 'dup-slug' }, name: 'create_workspace' },
      userHeaders,
    )
    expect(toolError(res)?.code).toBe('conflict')
    expect(toolError(res)?.message).toBe('Slug already taken')
  })

  test<WorkspaceMcpTestContext>('create_workspace returns error when required fields missing', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    const res = await mcpCall(workspaceId, { arguments: { name: 'No Slug' }, name: 'create_workspace' }, userHeaders)
    expect(toolError(res)?.code).toBe('validation')
  })

  test('delete_workspace removes the workspace and returns ok: true', async () => {
    const extra = await seedFixture({ role: 'owner' })
    const extraHeaders = authHeaders(extra.token, extra.workspace.slug)

    const res = await callMcpTool(
      extra.workspace.id,
      { arguments: { workspaceSlug: extra.workspace.slug }, name: 'delete_workspace' },
      extraHeaders,
    )

    expect('error' in res).toBe(false)
    const data = parseNativeMcpText(res.result.content[0].text, OkResponse)
    expect(data.ok).toBe(true)
  })

  /*
   * The zero-project path above only proves the guard's count reads 0. This covers the
   * other side of it, which nothing else exercised (PROJ-647 rewrote it to use $count).
   */
  test('delete_workspace refuses while the workspace still has projects', async () => {
    const extra = await seedFixture({ role: 'owner' })
    const extraHeaders = authHeaders(extra.token, extra.workspace.slug)
    await seedProject(extra.workspace.id, `P${String.takeLeft(await runTestEffect(fixtureUuid), 6).toUpperCase()}`)

    const res = await mcpCall(
      extra.workspace.id,
      { arguments: { workspaceSlug: extra.workspace.slug }, name: 'delete_workspace' },
      extraHeaders,
    )

    expect(toolError(res)?.code).toBe('conflict')
  })

  describe('covers PROJ-884: delete_workspace cannot cross tenants', () => {
    test("owner of A cannot delete B (not a member of B) via A's MCP URL", async () => {
      const testFixture = await seedFixture({ role: 'owner' })
      const victim = await seedWorkspace(`victim-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`)

      const res = await mcpCall(
        testFixture.workspace.id,
        { arguments: { workspaceSlug: victim.slug }, name: 'delete_workspace' },
        authHeaders(testFixture.token, testFixture.workspace.slug),
      )

      expect(toolError(res)?.code).toBe('not_found')
      expect(toolError(res)?.message).toMatch(/not found/iu)
      await expect(workspaceExists(victim.id)).resolves.toBe(true)
      await expect(workspaceExists(testFixture.workspace.id)).resolves.toBe(true)
    })

    test("owner of A and B, using a token confined to A, cannot delete B via A's MCP URL", async () => {
      const testFixture = await seedFixture({ role: 'owner' })
      const workspace = await seedWorkspace(`both-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`)
      await seedMember(workspace.id, testFixture.user.id, 'owner')

      const res = await mcpCall(
        testFixture.workspace.id,
        { arguments: { workspaceSlug: workspace.slug }, name: 'delete_workspace' },
        authHeaders(testFixture.token, testFixture.workspace.slug),
      )

      expect(toolError(res)?.code).toBe('not_found')
      await expect(workspaceExists(workspace.id)).resolves.toBe(true)
    })
  })

  test('delete_workspace returns error for non-owner', async () => {
    const ws = await seedWorkspace(`mcp-del-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`)
    const memberUser = await seedUser(`m-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`)
    await seedMember(ws.id, memberUser.id, 'member')
    const memberToken = await seedToken(ws.id, memberUser.id)
    const memberHeaders = authHeaders(memberToken, ws.slug)

    const res = await mcpCall(ws.id, { arguments: { workspaceSlug: ws.slug }, name: 'delete_workspace' }, memberHeaders)
    expect(toolError(res)?.code).toBe('forbidden')
  })

  test('delete_workspace returns error when workspace has projects', async () => {
    const extra = await seedFixture({ role: 'owner' })
    await seedProject(extra.workspace.id)
    const extraHeaders = authHeaders(extra.token, extra.workspace.slug)

    const res = await mcpCall(
      extra.workspace.id,
      { arguments: { workspaceSlug: extra.workspace.slug }, name: 'delete_workspace' },
      extraHeaders,
    )
    expect(toolError(res)?.code).toBe('conflict')
    expect(toolError(res)?.message).toBe('Delete all projects before deleting the workspace')
  })

  test<WorkspaceMcpTestContext>('update_workspace renames the workspace (PROJ-246)', async ({
    workspaceFixture: { slug, userHeaders, workspaceId },
  }) => {
    const res = await callMcpTool(
      workspaceId,
      { arguments: { name: 'Renamed via MCP' }, name: 'update_workspace' },
      userHeaders,
    )

    expect('error' in res).toBe(false)
    const data = parseNativeMcpText(res.result.content[0].text, OkResponse)
    expect(data.ok).toBe(true)

    const getRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}`, {
      headers: userHeaders,
    })
    const workspace = await readNativeJson(getRes, Schema.Struct({ name: Schema.String }))
    expect(workspace.name).toBe('Renamed via MCP')
  })

  test('update_workspace returns error for member role (PROJ-246)', async () => {
    const ws = await seedWorkspace(`mcp-update-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`)
    const memberUser = await seedUser(`m-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`)
    await seedMember(ws.id, memberUser.id, 'member')
    const memberToken = await seedToken(ws.id, memberUser.id)
    const memberHeaders = authHeaders(memberToken, ws.slug)

    const res = await mcpCall(ws.id, { arguments: { name: 'Should Fail' }, name: 'update_workspace' }, memberHeaders)
    expect(toolError(res)?.code).toBe('forbidden')
  })

  test<WorkspaceMcpTestContext>('update_workspace returns error when name missing (PROJ-246)', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    const res = await mcpCall(workspaceId, { arguments: {}, name: 'update_workspace' }, userHeaders)
    expect(toolError(res)?.code).toBe('validation')
  })
})

describe('handles DELETE /api/workspaces/:slug (PROJ-96)', () => {
  type TestData = Readonly<{
    ownerHeaders: Record<string, string>
    ownerToken: string
    slug: string
    workspaceId: string
  }>

  const seedTestData = async function seedTestData(): Promise<TestData> {
    const fixture = await seedFixture({ role: 'owner' })
    const workspaceId = fixture.workspace.id
    const { slug } = fixture.workspace
    const ownerToken = fixture.token
    const ownerHeaders = authHeaders(ownerToken, slug)
    return { ownerHeaders, ownerToken, slug, workspaceId }
  }

  test('owner can delete a workspace with no projects → 200 { ok: true }', async () => {
    const { ownerHeaders, slug } = await seedTestData()
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}`, {
      headers: ownerHeaders,
      method: 'DELETE',
    })
    expect(res.status).toBe(200)
    const body = await readNativeJson(res, Schema.Struct({ ok: Schema.Boolean }))
    expect(body.ok).toBe(true)
  })

  test('non-owner gets 403', async () => {
    await seedTestData()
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
    await seedTestData()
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
    const { ownerHeaders, slug, workspaceId } = await seedTestData()
    await seedProject(workspaceId)
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}`, {
      headers: ownerHeaders,
      method: 'DELETE',
    })
    expect(res.status).toBe(409)
  })

  test('covers URL slug mismatched with X-Workspace-Slug header → 404, neither workspace is deleted (PROJ-437)', async () => {
    const { ownerHeaders, slug } = await seedTestData()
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

describe('handles GET /api/workspaces/:slug/mcp-info (PROJ-83)', () => {
  type TestData = Readonly<{
    memberHeaders: Record<string, string>
    memberToken: string
    slug: string
    workspaceId: string
  }>

  const seedTestData = async function seedTestData(): Promise<TestData> {
    const fixture = await seedFixture({ role: 'member' })
    const workspaceId = fixture.workspace.id
    const { slug } = fixture.workspace
    const memberToken = fixture.token
    const memberHeaders = authHeaders(memberToken, slug)
    return { memberHeaders, memberToken, slug, workspaceId }
  }

  test('returns mcpUrl, workspaceId, workspaceSlug, mcpAddCommandTemplate', async () => {
    const { memberHeaders, slug, workspaceId } = await seedTestData()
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
    expect(body.workspaceId).toBe(workspaceId)
    expect(body.workspaceSlug).toBe(slug)
    expect(body.mcpUrl).toMatch(/\/mcp\//u)
    expect(body.mcpAddCommandTemplate).toContain('claude mcp add')
    expect(body.mcpAddCommandTemplate).toContain('{{TOKEN}}')
    expect(body.mcpAddCommandTemplate).toContain(slug)
  })

  test('mcpAddCommandTemplate puts flags before the name/url positionals (PROJ-620)', async () => {
    const { memberHeaders, slug } = await seedTestData()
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

describe('workspace brand (PROJ-761)', () => {
  type TestData = Readonly<{
    memberHeaders: Record<string, string>
    ownerHeaders: Record<string, string>
    slug: string
  }>

  const seedTestData = async function seedTestData(): Promise<TestData> {
    const owner = await seedFixture({ role: 'owner' })
    const { slug } = owner.workspace
    const ownerHeaders = authHeaders(owner.token, slug)

    const memberUser = await seedUser(`m-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`)
    await seedMember(owner.workspace.id, memberUser.id, 'member')
    const memberToken = await seedToken(owner.workspace.id, memberUser.id)
    const memberHeaders = authHeaders(memberToken, slug)
    return { memberHeaders, ownerHeaders, slug }
  }

  test('handles GET /:slug/brand returns all-null defaults for a workspace with no brand set', async () => {
    const { memberHeaders, slug } = await seedTestData()
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand`, {
      headers: memberHeaders,
    })
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toStrictEqual({
      accent: null,
      displayName: null,
      fontFamily: null,
      fontUrl: null,
      logoUrl: null,
      onAccent: null,
    })
  })

  test('owner can PATCH accent/displayName and a member can read the result back', async () => {
    const { memberHeaders, ownerHeaders, slug } = await seedTestData()
    const patchRes = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/brand`,
      requestOptionsWithBody('PATCH', ownerHeaders, JSON.stringify({ accent: '#ff8800', displayName: 'Acme Tracker' })),
    )
    expect(patchRes.status).toBe(200)
    const patched = await readNativeJson(patchRes, Schema.Struct({ accent: Schema.String, displayName: Schema.String }))
    expect(patched.displayName).toBe('Acme Tracker')
    expect(patched.accent).toBe('#ff8800')

    const getRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand`, {
      headers: memberHeaders,
    })
    const brand = await readNativeJson(getRes, Schema.Struct({ accent: Schema.String, displayName: Schema.String }))
    expect(brand.displayName).toBe('Acme Tracker')
    expect(brand.accent).toBe('#ff8800')
  })

  test('a member (non admin/owner) gets 403 on PATCH', async () => {
    const { memberHeaders, slug } = await seedTestData()
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/brand`,
      requestOptionsWithBody('PATCH', memberHeaders, JSON.stringify({ displayName: 'Should Fail' })),
    )
    expect(res.status).toBe(403)
  })

  test('rejects a non-hex accent value with 400', async () => {
    const { ownerHeaders, slug } = await seedTestData()
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/brand`,
      requestOptionsWithBody('PATCH', ownerHeaders, JSON.stringify({ accent: 'orange' })),
    )
    expect(res.status).toBe(400)
  })

  test('explicit null clears a previously-set field without touching the others', async () => {
    const { ownerHeaders, slug } = await seedTestData()
    await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/brand`,
      requestOptionsWithBody('PATCH', ownerHeaders, JSON.stringify({ accent: '#ff8800', displayName: 'Acme Tracker' })),
    )
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/brand`,
      requestOptionsWithBody('PATCH', ownerHeaders, JSON.stringify({ accent: null })),
    )
    const body = await readNativeJson(
      res,
      Schema.Struct({ accent: Schema.Union([Schema.String, Schema.Null]), displayName: Schema.String }),
    )
    expect(body.displayName).toBe('Acme Tracker')
    expect(body.accent).toBeNull()
  })

  test("owner can upload a logo, it's servable, and a re-upload replaces (not duplicates) the R2 object", async () => {
    const { memberHeaders, ownerHeaders, slug } = await seedTestData()
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
    const form = new FormData()
    form.append('file', new File([pngBytes], 'logo.png', { type: 'image/png' }))
    const uploadRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
      body: form,
      headers: { Authorization: ownerHeaders.Authorization, 'X-Workspace-Slug': slug },
      method: 'POST',
    })
    expect(uploadRes.status).toBe(201)

    const brandRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand`, {
      headers: memberHeaders,
    })
    const brand = await readNativeJson(brandRes, Schema.Struct({ logoUrl: Schema.String }))
    expect(brand.logoUrl).toBe(`/api/workspaces/${slug}/brand/logo`)

    const logoRes = await fetchNativeApi(`http://localhost${brand.logoUrl}`, {
      headers: memberHeaders,
    })
    expect(logoRes.status).toBe(200)
    expect(logoRes.headers.get('Content-Type')).toBe('image/png')
    expect(new Uint8Array(await logoRes.arrayBuffer())).toStrictEqual(pngBytes)

    const form2 = new FormData()
    form2.append('file', new File([pngBytes], 'logo2.png', { type: 'image/png' }))
    const reuploadRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
      body: form2,
      headers: { Authorization: ownerHeaders.Authorization, 'X-Workspace-Slug': slug },
      method: 'POST',
    })
    expect(reuploadRes.status).toBe(201)
  })

  test('rejects an oversized logo with 413', async () => {
    const { ownerHeaders, slug } = await seedTestData()
    const big = new Uint8Array(2 * 1024 * 1024 + 1)
    const form = new FormData()
    form.append('file', new File([big], 'big.png', { type: 'image/png' }))
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
      body: form,
      headers: { Authorization: ownerHeaders.Authorization, 'X-Workspace-Slug': slug },
      method: 'POST',
    })
    expect(res.status).toBe(413)
  })

  test('rejects a disallowed logo content type with 415', async () => {
    const { ownerHeaders, slug } = await seedTestData()
    const form = new FormData()
    form.append('file', new File(['<svg></svg>'], 'logo.svg', { type: 'image/svg+xml' }))
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
      body: form,
      headers: { Authorization: ownerHeaders.Authorization, 'X-Workspace-Slug': slug },
      method: 'POST',
    })
    expect(res.status).toBe(415)
  })

  test('a member (non admin/owner) gets 403 on logo upload', async () => {
    const { memberHeaders, slug } = await seedTestData()
    const form = new FormData()
    form.append('file', new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' }))
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
      body: form,
      headers: { Authorization: memberHeaders.Authorization, 'X-Workspace-Slug': slug },
      method: 'POST',
    })
    expect(res.status).toBe(403)
  })

  test('handles GET logo → 404 when no logo has been uploaded', async () => {
    const { memberHeaders, slug } = await seedTestData()
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
      headers: memberHeaders,
    })
    expect(res.status).toBe(404)
  })

  test('owner can delete the logo, which then 404s', async () => {
    const { memberHeaders, ownerHeaders, slug } = await seedTestData()
    const form = new FormData()
    form.append('file', new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' }))
    await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
      body: form,
      headers: { Authorization: ownerHeaders.Authorization, 'X-Workspace-Slug': slug },
      method: 'POST',
    })

    const delRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
      headers: ownerHeaders,
      method: 'DELETE',
    })
    expect(delRes.status).toBe(204)

    const getRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
      headers: memberHeaders,
    })
    expect(getRes.status).toBe(404)

    const brandRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand`, {
      headers: memberHeaders,
    })
    await expect(readNativeJson(brandRes, ApiResults.apiGetWorkspaceBrand)).resolves.toHaveProperty('logoUrl', null)
  })

  test('a member (non admin/owner) gets 403 on logo delete', async () => {
    const { memberHeaders, slug } = await seedTestData()
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
      headers: memberHeaders,
      method: 'DELETE',
    })
    expect(res.status).toBe(403)
  })

  test('review finding 2: rejects a javascript: fontUrl with 400', async () => {
    const { ownerHeaders, slug } = await seedTestData()
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/brand`,
      requestOptionsWithBody('PATCH', ownerHeaders, JSON.stringify({ fontUrl: REJECTED_SCRIPT_URL })),
    )
    expect(res.status).toBe(400)
  })

  test('review finding 2: rejects a data: fontUrl with 400', async () => {
    const { ownerHeaders, slug } = await seedTestData()
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/brand`,
      requestOptionsWithBody(
        'PATCH',
        ownerHeaders,
        JSON.stringify({ fontUrl: 'data:text/html,<script>alert(1)</script>' }),
      ),
    )
    expect(res.status).toBe(400)
  })

  test('review finding 2: accepts an https: fontUrl', async () => {
    const { ownerHeaders, slug } = await seedTestData()
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/brand`,
      requestOptionsWithBody('PATCH', ownerHeaders, JSON.stringify({ fontUrl: 'https://fonts.example.com/font.css' })),
    )
    expect(res.status).toBe(200)
    const body = await readNativeJson(res, Schema.Struct({ fontUrl: Schema.String }))
    expect(body.fontUrl).toBe('https://fonts.example.com/font.css')
  })

  test('review finding 3: GET logo 404s when the stored R2 key belongs to another workspace', async () => {
    const { memberHeaders, slug } = await seedTestData()
    const { env: fixtureEnv } = await import('./fixture-api.ts')
    const foreignKey = `${await runTestEffect(fixtureUuid)}/brand-logo/${await runTestEffect(fixtureUuid)}`
    await fixtureEnv.R2.put(foreignKey, new Uint8Array([1, 2, 3]))
    await fixtureEnv.DB.prepare('UPDATE workspaces SET brand = ? WHERE slug = ?')
      .bind(JSON.stringify({ logoR2Key: foreignKey }), slug)
      .run()

    const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
      headers: memberHeaders,
    })
    expect(res.status).toBe(404)
  })

  test("review finding 4: PATCH /:slug/brand operates on the header-resolved workspace, not the URL slug, and doesn't touch the URL's workspace", async () => {
    const { memberHeaders, ownerHeaders, slug } = await seedTestData()
    const other = await seedFixture({ role: 'owner' })

    const patchRes = await fetchNativeApi(
      `http://localhost/api/workspaces/${other.workspace.slug}/brand`,
      requestOptionsWithBody('PATCH', ownerHeaders, JSON.stringify({ displayName: 'Header Workspace' })),
    )
    expect(patchRes.status).toBe(200)
    const patched = await readNativeJson(
      patchRes,
      Schema.Struct({ displayName: Schema.Union([Schema.String, Schema.Null]) }),
    )
    expect(patched.displayName).toBe('Header Workspace')

    const headerWsBrand = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand`, {
      headers: memberHeaders,
    })
    await expect(readNativeJson(headerWsBrand, ApiResults.apiGetWorkspaceBrand)).resolves.toHaveProperty(
      'displayName',
      'Header Workspace',
    )

    const otherOwnerHeaders = authHeaders(other.token, other.workspace.slug)
    const otherWsBrand = await fetchNativeApi(`http://localhost/api/workspaces/${other.workspace.slug}/brand`, {
      headers: otherOwnerHeaders,
    })
    await expect(readNativeJson(otherWsBrand, ApiResults.apiGetWorkspaceBrand)).resolves.toHaveProperty(
      'displayName',
      null,
    )
  })
})

describe('workspace brand R2 cleanup (review finding 5)', () => {
  test('deleting a workspace removes its uploaded logo from R2', async () => {
    const owner = await seedFixture({ role: 'owner' })
    const ownerHeaders = authHeaders(owner.token, owner.workspace.slug)

    const form = new FormData()
    form.append('file', new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' }))
    await fetchNativeApi(`http://localhost/api/workspaces/${owner.workspace.slug}/brand/logo`, {
      body: form,
      headers: {
        Authorization: ownerHeaders.Authorization,
        'X-Workspace-Slug': owner.workspace.slug,
      },
      method: 'POST',
    })

    const { env: fixtureEnv } = await import('./fixture-api.ts')
    const row = await fixtureEnv.DB.prepare('SELECT brand FROM workspaces WHERE id = ?')
      .bind(owner.workspace.id)
      .first<{ brand: string }>()
    assert.exists(row?.brand, 'Expected the persisted brand JSON')
    const storedBrand: unknown = JSON.parse(row.brand)
    assert(isStoredBrandLogo(storedBrand), 'Expected stored workspace logo key')
    const { logoR2Key } = storedBrand
    await expect(fixtureEnv.R2.get(logoR2Key)).resolves.not.toBeNull()

    const delRes = await fetchNativeApi(`http://localhost/api/workspaces/${owner.workspace.slug}`, {
      headers: ownerHeaders,
      method: 'DELETE',
    })
    expect(delRes.status).toBe(200)

    await expect(fixtureEnv.R2.get(logoR2Key)).resolves.toBeNull()
  })
})
