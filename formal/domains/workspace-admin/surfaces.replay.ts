import { Predicate, Schema } from 'effect'
import { makeCoreClient } from 'projektor/core-client'
import { assert, describe, expect, test } from 'vite-plus/test'

import { createCoreFixtureSession, env } from '#api/test/fixture-api.ts'
import { authHeaders, seedProject, seedToken, seedUser, seedUserToken } from '#api/test/helpers.ts'
import { fetchNativeMcpTool } from '#api/test/native-fetch.ts'
import { resetRateLimits } from '#api/test/rate-limit-reset.ts'
import { readNativeJson } from '#api/test/response-json.ts'
import { HTTP_CREATED, HTTP_FORBIDDEN, HTTP_OK, HTTP_UNAUTHORIZED } from '#contracts/http-status.ts'

import {
  apiBase,
  asHuman,
  expectHttpStatus,
  humanHeaders,
  nativeApi,
  postJson,
  replayTimeoutMs,
  runCoreGroupCreated,
  runCoreOk,
  runCoreTokenCreated,
  setupActors,
} from './replay-helpers.ts'
import type { ActorFixture } from './replay-helpers.ts'

const TokenOnlyResponse = Schema.Struct({ token: Schema.String })
const mcpGroupIdPattern = /\\"id\\":\\"(?<id>[^\\"]+)\\"/u

const verifyPatAndConnectors = async (ctx: ActorFixture): Promise<void> => {
  const denied = await postJson(`${apiBase}/auth/tokens`, ctx.headersByActor.Owner, {
    name: 'pat-denied',
    scopes: ['read'],
  })
  expect(denied.status).toBe(HTTP_FORBIDDEN)

  const created = await asHuman(ctx.owner.email, async () =>
    nativeApi(`${apiBase}/auth/tokens`, {
      body: JSON.stringify({ name: 'pat-human', scopes: ['read'], workspaceId: ctx.workspace.id }),
      headers: humanHeaders(ctx.workspace.slug),
      method: 'POST',
    }),
  )
  expect(created.status).toBe(HTTP_CREATED)
  const { token: patSecret } = await readNativeJson(created, TokenOnlyResponse)
  const wsUrl = `${apiBase}/api/workspaces/${ctx.workspace.slug}`
  await expectHttpStatus(wsUrl, { headers: authHeaders(patSecret, ctx.workspace.slug) }, HTTP_OK)

  const patRow = await env.DB.prepare('SELECT id FROM api_tokens WHERE name = ? AND user_id = ?')
    .bind('pat-human', ctx.owner.id)
    .first<{ id: string }>()
  assert(Predicate.isNotNullish(patRow))
  const revoked = await asHuman(ctx.owner.email, async () =>
    nativeApi(`${apiBase}/auth/tokens/${patRow.id}`, {
      headers: humanHeaders(ctx.workspace.slug),
      method: 'DELETE',
    }),
  )
  expect(revoked.status).toBe(HTTP_OK)
  await expectHttpStatus(wsUrl, { headers: authHeaders(patSecret, ctx.workspace.slug) }, HTTP_UNAUTHORIZED)

  await expectHttpStatus(`${wsUrl}/connectors`, { headers: ctx.headersByActor.Owner }, HTTP_FORBIDDEN)
  await expectHttpStatus(
    `${wsUrl}/connectors/nonexistent`,
    { headers: ctx.headersByActor.Owner, method: 'DELETE' },
    HTTP_FORBIDDEN,
  )
}

const verifyCoreWebSettings = async (ctx: ActorFixture, projectId: string): Promise<void> => {
  const session = await createCoreFixtureSession({
    ADMIN_EMAILS: '',
    AUTO_JOIN_ROLE: 'none',
    DEV_USER_EMAIL: ctx.owner.email,
    ENVIRONMENT: 'development',
    RATE_LIMIT_API_MAX: '1000',
    RATE_LIMIT_AUTH_MAX: '1000',
    RATE_LIMIT_TEST_EPOCH: `wsadmin-${ctx.workspace.id}`,
    WORKSPACE_DOMAIN_MAP: '',
  })
  const core = makeCoreClient(session)
  const webReq = {
    headers: [],
    method: 'GET' as const,
    url: `https://front.example/settings/groups?workspace=${ctx.workspace.slug}`,
  }
  const makeProof = (
    tag: string,
  ): { request: { headers: [string, string][]; method: 'POST'; url: string }; workspaceSlug: string } => ({
    request: {
      headers: [
        ['origin', 'https://front.example'],
        ['cf-connecting-ip', `198.51.100.${tag}`],
      ],
      method: 'POST',
      url: `https://front.example/settings/groups/create?workspace=${ctx.workspace.slug}`,
    },
    workspaceSlug: ctx.workspace.slug,
  })

  await runCoreOk(core.browserWorkspaceBrand(webReq, ctx.workspace.slug))
  await runCoreOk(core.webSettingsGroups(webReq, ctx.workspace.id))
  const groupId = await runCoreGroupCreated(core.webCreateGroup(makeProof('1'), { name: 'Web Settings Group' }))
  await runCoreOk(core.webUpdateGroup(makeProof('2'), groupId, { description: 'Updated', name: 'Web Settings Group' }))
  await runCoreOk(core.webAddGroupMember(makeProof('3'), groupId, { userId: ctx.ordinary.id }))
  await runCoreOk(core.webSetGroupGrant(makeProof('4'), { groupId, projectId, role: 'viewer' }))
  await runCoreOk(core.webRemoveGroupGrant(makeProof('5'), groupId, projectId))
  await runCoreOk(core.webRemoveGroupMember(makeProof('6'), groupId, ctx.ordinary.id))
  await runCoreOk(core.webDeleteGroup(makeProof('7'), groupId))

  const webTok = await runCoreTokenCreated(core.webCreateToken(makeProof('8'), { name: 'web-tok', scopes: ['read'] }))
  expect(webTok.token).toMatch(/^pk_/u)
  await runCoreOk(core.webRevokeToken(makeProof('9'), webTok.id))
  await expectHttpStatus(
    `${apiBase}/api/workspaces/${ctx.workspace.slug}`,
    { headers: authHeaders(webTok.token, ctx.workspace.slug) },
    HTTP_UNAUTHORIZED,
  )
}

const verifyMcpGroupTools = async (ctx: ActorFixture, projectId: string): Promise<void> => {
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Response> => {
    await resetRateLimits()
    const res = await fetchNativeMcpTool(ctx.workspace.id, { arguments: args, name }, ctx.headersByActor.Owner)
    expect(res.status).toBe(HTTP_OK)
    return res
  }
  await call('list_groups')
  await call('list_member_groups')
  const created = await call('create_group', { name: 'MCP Group' })
  const match = mcpGroupIdPattern.exec(await created.text())
  const groupId = match?.groups?.id
  assert(Predicate.isNotNullish(groupId))
  await call('get_group', { groupId })
  await call('update_group', { groupId, name: 'MCP Group Renamed' })
  await call('add_group_member', { groupId, userId: ctx.ordinary.id })
  await call('set_group_grant', { groupId, projectId, role: 'viewer' })
  await call('remove_group_grant', { groupId, projectId })
  await call('remove_group_member', { groupId, userId: ctx.ordinary.id })
  await call('delete_group', { groupId })
}

const verifyMcpWorkspaceCreateDelete = async (ctx: ActorFixture): Promise<void> => {
  const slug = `mcp-ws-${ctx.workspace.slug}`
  const userPat = await seedUserToken(ctx.owner.id)
  await resetRateLimits()
  const createRes = await fetchNativeMcpTool(
    ctx.workspace.id,
    { arguments: { name: 'MCP Temp WS', slug }, name: 'create_workspace' },
    authHeaders(userPat, ctx.workspace.slug),
  )
  expect(createRes.status).toBe(HTTP_OK)
  const wsRow = await env.DB.prepare('SELECT id FROM workspaces WHERE slug = ?').bind(slug).first<{ id: string }>()
  assert(Predicate.isNotNullish(wsRow))
  const wsTok = await seedToken(wsRow.id, ctx.owner.id)
  await resetRateLimits()
  const delRes = await fetchNativeMcpTool(
    wsRow.id,
    { arguments: { slug }, name: 'delete_workspace' },
    authHeaders(wsTok, slug),
  )
  expect(delRes.status).toBe(HTTP_OK)
}

const verifyMcpWorkspaceTools = async (ctx: ActorFixture): Promise<void> => {
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Response> => {
    await resetRateLimits()
    const res = await fetchNativeMcpTool(ctx.workspace.id, { arguments: args, name }, ctx.headersByActor.Owner)
    expect(res.status).toBe(HTTP_OK)
    return res
  }
  await call('list_workspaces')
  await call('list_members')
  await call('get_workspace_brand')
  await call('update_workspace_brand', { displayName: 'MCP Brand' })
  await call('update_workspace', { name: 'MCP Renamed' })

  const invitedUser = await seedUser(`mcp-invite-${ctx.workspace.slug}@example.com`)
  await call('invite_member', { email: invitedUser.email, role: 'member' })
  await call('update_member_role', { role: 'viewer', userId: invitedUser.id })
  await call('remove_member', { userId: invitedUser.id })
  await verifyMcpWorkspaceCreateDelete(ctx)
}

describe('workspace-admin auxiliary surfaces (PATs, Core-Web settings, MCP tools)', () => {
  test('verifies PATs, connectors, core-web settings RPCs, and MCP tools', { timeout: replayTimeoutMs }, async () => {
    expect.hasAssertions()
    const ctx = await setupActors()
    const project = await seedProject(ctx.workspace.id, 'WEB')
    await verifyPatAndConnectors(ctx)
    await verifyCoreWebSettings(ctx, project.id)
    await verifyMcpGroupTools(ctx, project.id)
    await verifyMcpWorkspaceTools(ctx)
  })
})
