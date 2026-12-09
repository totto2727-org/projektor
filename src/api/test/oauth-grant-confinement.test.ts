import { assert, beforeEach, describe, expect, test } from '@effect/vitest'
import { String } from 'effect'

import { HTTP_OK } from '#contracts/http-status.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedMember, seedProject, seedToken, seedUser, seedWorkspace } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import {
  HOST,
  ORCA_REDIRECT,
  exchange,
  registerClient,
  connect,
  mcpCall,
  seedWorkspaceOwner,
  createOAuthBrowser,
} from './oauth-flow-fixture.ts'
import type { TokenResponse, OAuthTestContext } from './oauth-flow-fixture.ts'
import { IdListResponse, McpRpcResponse, parseNativeMcpText, readNativeJson } from './response-json.ts'

type GrantAdminData = Readonly<{
  email: string
  workspaceId: string
}>

const seedGrantAdmin = async function seedGrantAdmin(): Promise<GrantAdminData> {
  const workspace = await seedWorkspace()
  const workspaceId = workspace.id
  const email = `grantee-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const user = await seedUser(email)
  await seedMember(workspaceId, user.id, 'admin')
  return { email, workspaceId }
}

const expectListedProject = async (response: Response, projectId: string): Promise<void> => {
  expect(response.status).toBe(HTTP_OK)

  const { error, result } = await readNativeJson(response, McpRpcResponse)

  expect(error).toBeUndefined()
  expect(result?.isError).not.toBe(true)

  const text = result?.content?.[0]?.text
  assert.isDefined(text)
  const projects = parseNativeMcpText(text, IdListResponse)

  expect(projects.map(({ id }) => id)).toStrictEqual([projectId])
}

const enforceGrantedScopes = async ({ browser }: OAuthTestContext): Promise<void> => {
  const { email, workspaceId } = await seedGrantAdmin()
  const project = await seedProject(workspaceId)
  const { tokens } = await connect(browser, { email, scope: 'projektor:read', workspaceId })

  const read = await mcpCall(workspaceId, tokens.access_token, { name: 'list_projects' })
  await expectListedProject(read, project.id)

  const write = await mcpCall(workspaceId, tokens.access_token, {
    name: 'create_project',
    arguments: { key: 'NOPE', name: 'nope' },
  })

  expect(write.status).toBe(403)
  expect(write.headers.get('WWW-Authenticate')).toContain('insufficient_scope')

  const { results } = await env.DB.prepare('SELECT id, key FROM projects WHERE workspace_id = ?')
    .bind(workspaceId)
    .all()

  expect(results).toStrictEqual([project])
}

const rotateRefreshToken = async ({ browser }: OAuthTestContext): Promise<void> => {
  const { email, workspaceId } = await seedGrantAdmin()
  const { tokens, clientId, resource } = await connect(browser, { email, workspaceId })
  const refreshGrant = (refresh_token: string): Record<string, string> =>
    fieldsInOrder([
      ['grant_type', 'refresh_token'],
      ['refresh_token', refresh_token],
      ['client_id', clientId],
      ['resource', resource],
    ])

  const first = await exchange(refreshGrant(tokens.refresh_token))

  expect(first.status).toBe(200)

  const body = await first.json<TokenResponse>()
  const second = body.refresh_token

  expect(second).not.toBe(tokens.refresh_token)

  /*
   * The library keeps the immediately-previous token usable on purpose: a refresh
   * response lost in transit would otherwise leave the client holding a token it
   * already spent and no way back. Asserted rather than assumed, because the
   * window is exactly one generation wide and the next assertion depends on it.
   */
  const graced = await exchange(refreshGrant(tokens.refresh_token))

  expect(graced.status).toBe(200)

  const responseBody = await graced.json<TokenResponse>()
  const third = responseBody.refresh_token

  /*
   * Two rotations on, the original is out of the window. A refresh token that
   * stayed valid indefinitely would make every one ever issued a live credential.
   */
  await exchange(refreshGrant(third))
  const replay = await exchange(refreshGrant(tokens.refresh_token))

  expect(replay.status).toBe(400)

  const replayBody = await replay.json<{ error: string }>()

  expect(replayBody.error).toBe('invalid_grant')
}

const revokeAtDiscoveryEndpoint = async ({ browser }: OAuthTestContext): Promise<void> => {
  const { email, workspaceId } = await seedGrantAdmin()
  /*
   * The AS metadata names the token endpoint as revocation_endpoint. If that ever
   * drifts to a path nothing serves, the SPA fallback answers 200 and a client
   * reports a token revoked that is still live.
   */
  const { tokens, clientId } = await connect(browser, { email, workspaceId })

  const revoked = await exchange({ token: tokens.access_token, client_id: clientId })

  expect(revoked.status).toBe(200)

  await expect(mcpCall(workspaceId, tokens.access_token, { name: 'list_projects' })).resolves.toHaveProperty(
    'status',
    401,
  )
}

const rejectPersonalTokenCreation = async ({ browser }: OAuthTestContext): Promise<void> => {
  const { workspace, email } = await seedWorkspaceOwner('pat')
  const { tokens } = await connect(browser, { email, workspaceId: workspace.id })

  const res = await fetchNativeApi(
    `${HOST}/auth/tokens`,
    requestOptionsWithBody(
      'POST',
      {
        Authorization: `Bearer ${tokens.access_token}`,
        'Content-Type': 'application/json',
        'CF-Connecting-IP': browser.clientIp,
      },
      JSON.stringify({ name: 'oauth-escape', scopes: ['*'] }),
    ),
  )

  expect(res.status).not.toBe(201)
  expect([401, 403]).toContain(res.status)

  const row = await env.DB.prepare('SELECT id FROM api_tokens WHERE name = ?').bind('oauth-escape').first()

  expect(row).toBeNull()
}

const rejectWorkspaceTokenCreation = async ({ browser }: OAuthTestContext): Promise<void> => {
  const { workspace, email } = await seedWorkspaceOwner('wstok')
  const { tokens } = await connect(browser, { email, workspaceId: workspace.id })

  const res = await fetchNativeApi(
    `${HOST}/api/workspaces/${workspace.slug}/tokens`,
    requestOptionsWithBody(
      'POST',
      {
        Authorization: `Bearer ${tokens.access_token}`,
        'X-Workspace-Slug': workspace.slug,
        'Content-Type': 'application/json',
        'CF-Connecting-IP': browser.clientIp,
      },
      JSON.stringify({ name: 'oauth-ws-escape', scopes: ['*'] }),
    ),
  )

  expect(res.status).not.toBe(201)
  expect([401, 403]).toContain(res.status)

  const row = await env.DB.prepare('SELECT id FROM api_tokens WHERE name = ?').bind('oauth-ws-escape').first()

  expect(row).toBeNull()
}

const rejectWorkspaceTokenRevocation = async ({ browser }: OAuthTestContext): Promise<void> => {
  const { workspace, user, email } = await seedWorkspaceOwner('wsrev')
  await seedToken(workspace.id, user.id)
  const target = await env.DB.prepare('SELECT id FROM api_tokens WHERE workspace_id = ? AND user_id = ?')
    .bind(workspace.id, user.id)
    .first<{ id: string }>()
  const { tokens } = await connect(browser, { email, workspaceId: workspace.id })

  const res = await fetchNativeApi(`${HOST}/api/workspaces/${workspace.slug}/tokens/${target?.id}`, {
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      'X-Workspace-Slug': workspace.slug,
      'CF-Connecting-IP': browser.clientIp,
    },
    method: 'DELETE',
  })

  expect([401, 403]).toContain(res.status)

  const still = await env.DB.prepare('SELECT id FROM api_tokens WHERE id = ?').bind(target?.id).first()

  expect(still).not.toBeNull()
}

describe('oauth authorization and grant lifecycle', () => {
  beforeEach<OAuthTestContext>(async (context) => {
    context.browser = await createOAuthBrowser()
  })

  describe('the issued token is bound to the workspace it was granted for', () => {
    // Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
    test<OAuthTestContext>('registers Orca and completes consent, the loopback callback and an MCP call', async ({
      browser,
    }) => {
      const { email, workspaceId } = await seedGrantAdmin()
      const project = await seedProject(workspaceId)
      const response = await registerClient(browser)

      expect(response.status).toBe(201)

      const client = await response.json<{ client_id: string }>()

      expect(client).toMatchObject({ redirect_uris: [ORCA_REDIRECT], token_endpoint_auth_method: 'none' })
      expect(client).not.toHaveProperty('client_secret')

      const { tokens } = await connect(browser, {
        email,
        workspaceId,
        clientId: client.client_id,
        redirectUri: ORCA_REDIRECT,
      })

      expect(tokens.token_type).toBe('bearer')

      const res = await mcpCall(workspaceId, tokens.access_token, { name: 'list_projects' })
      await expectListedProject(res, project.id)
    })

    test<OAuthTestContext>("refuses the same token against another workspace's MCP endpoint", async ({ browser }) => {
      const { email, workspaceId } = await seedGrantAdmin()
      /*
       * The whole point of RFC 8707 audience binding. The grant names one workspace;
       * spending it anywhere else must fail, even though the user is a real member of
       * this second workspace too.
       */
      const second = await seedWorkspace()
      const user = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>()
      assert(user)
      await seedMember(second.id, user.id, 'admin')

      const { tokens } = await connect(browser, { email, workspaceId })
      const res = await mcpCall(second.id, tokens.access_token, { name: 'list_projects' })

      expect(res.status).toBe(401)
    })

    test<OAuthTestContext>('grants only the scopes that were asked for', async (context) => {
      expect.hasAssertions()

      await enforceGrantedScopes(context)
    })

    test<OAuthTestContext>('rotates the refresh token, keeping exactly one generation alive', async (context) => {
      expect.hasAssertions()

      await rotateRefreshToken(context)
    })

    test<OAuthTestContext>('revokes a token at the endpoint the discovery document advertises', async (context) => {
      expect.hasAssertions()

      await revokeAtDiscoveryEndpoint(context)
    })
  })

  describe('an OAuth grant cannot mint a personal access token (PROJ-903)', () => {
    test<OAuthTestContext>('handles POST /auth/tokens with an OAuth access token is refused and mints nothing', async (context) => {
      expect.hasAssertions()

      await rejectPersonalTokenCreation(context)
    })
  })

  describe('an OAuth grant cannot mint or revoke a workspace token (PROJ-917)', () => {
    test<OAuthTestContext>('handles POST /api/workspaces/:slug/tokens with an OAuth access token is refused', async (context) => {
      expect.hasAssertions()

      await rejectWorkspaceTokenCreation(context)
    })

    test<OAuthTestContext>('handles DELETE /api/workspaces/:slug/tokens/:id with an OAuth access token is refused', async (context) => {
      expect.hasAssertions()

      await rejectWorkspaceTokenRevocation(context)
    })
  })
})
