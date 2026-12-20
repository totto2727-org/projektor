import { assert, beforeEach, describe, expect, test } from '@effect/vitest'
import { String } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochMilliseconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runIndexedInOrder, runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedMember, seedUser, seedWorkspace } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import {
  HOST,
  CLIENT_REDIRECT,
  browserHeaders,
  accessJwt,
  seedOAuthClientId,
  PKCE,
  authorizeUrl,
  consentTokenFrom,
  redirectLocation,
  postConsent,
  exchange,
  connect,
  mcpCall,
  createOAuthBrowser,
} from './oauth-flow-fixture.ts'
import type { TokenResponse, OAuthTestContext } from './oauth-flow-fixture.ts'

type TokenMemberData = Readonly<{
  email: string
  workspaceId: string
}>

const seedTokenMember = async function seedTokenMember(): Promise<TokenMemberData> {
  const workspace = await seedWorkspace()
  const workspaceId = workspace.id
  const email = `token-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const user = await seedUser(email)
  await seedMember(workspaceId, user.id, 'member')
  return { email, workspaceId }
}

const revokeGrantOnCodeReplay = async ({ browser }: OAuthTestContext): Promise<void> => {
  const { email, workspaceId } = await seedTokenMember()
  /*
   * OAuth 2.1's response to a stolen code: a second presentation means either the
   * client or an attacker is replaying, and the safe reading is that the code
   * leaked. Both parties lose the grant rather than one of them keeping it.
   */
  const jwt = await accessJwt(browser, email)
  const clientId = await seedOAuthClientId()
  const { verifier, challenge } = PKCE
  const resource = `${HOST}/mcp/${workspaceId}`

  const consentPage = await fetchNativeApi(authorizeUrl({ challenge, clientId, resource }), {
    headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }),
  })
  const approved = await postConsent(
    browser,
    { consent_token: consentTokenFrom(await consentPage.text()), decision: 'approve' },
    jwt,
  )
  const code = redirectLocation(approved).searchParams.get('code')
  assert(isNonEmptyText(code))
  const body = {
    grant_type: 'authorization_code',
    code,
    redirect_uri: CLIENT_REDIRECT,
    client_id: clientId,
    code_verifier: verifier,
    resource,
  }

  const first = await exchange(body)

  expect(first.status).toBe(200)

  const tokens = await first.json<TokenResponse>()

  const replay = await exchange(body)

  expect(replay.status).toBe(400)
  // RFC 6749 §5.2 wire shape. Claude's refresh path keys off this exact code.
  await expect(replay.json()).resolves.toMatchObject({ error: 'invalid_grant' })

  /*
   * The access token already handed out is gone too — that is what makes this a
   * revocation rather than just a rejected second exchange.
   */
  await expect(mcpCall(workspaceId, tokens.access_token, { name: 'list_projects' })).resolves.toHaveProperty(
    'status',
    401,
  )
}

const rejectWrongVerifier = async ({ browser }: OAuthTestContext): Promise<void> => {
  const { email, workspaceId } = await seedTokenMember()
  const jwt = await accessJwt(browser, email)
  const clientId = await seedOAuthClientId()
  const { challenge } = PKCE
  const resource = `${HOST}/mcp/${workspaceId}`

  const consentPage = await fetchNativeApi(authorizeUrl({ challenge, clientId, resource }), {
    headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }),
  })
  const approved = await postConsent(
    browser,
    { consent_token: consentTokenFrom(await consentPage.text()), decision: 'approve' },
    jwt,
  )
  const code = redirectLocation(approved).searchParams.get('code')
  assert(isNonEmptyText(code))

  /*
   * A code intercepted from the redirect is worthless without the verifier that
   * only the client that started the flow holds.
   */
  const unrelatedVerifier = 'unrelated-verifier-for-rejecting-this-s256-challenge'
  const res = await exchange({
    grant_type: 'authorization_code',
    code,
    redirect_uri: CLIENT_REDIRECT,
    client_id: clientId,
    code_verifier: unrelatedVerifier,
    resource,
  })

  expect(res.status).toBe(400)
  await expect(res.json()).resolves.toMatchObject({ error: 'invalid_grant' })
}

const enforceCurrentMembership = async ({ browser }: OAuthTestContext): Promise<void> => {
  /*
   * The property that makes a connector token safe to hold for a long time: role
   * and membership are read from D1 on every request, so offboarding someone kills
   * their connectors with no token bookkeeping at all.
   */
  const workspace = await seedWorkspace()
  const email = `offboard-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const user = await seedUser(email)
  await seedMember(workspace.id, user.id, 'member')

  const { tokens } = await connect(browser, { email, workspaceId: workspace.id })

  await expect(mcpCall(workspace.id, tokens.access_token, { name: 'list_projects' })).resolves.toHaveProperty(
    'status',
    200,
  )

  await env.DB.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
    .bind(workspace.id, user.id)
    .run()

  await expect(mcpCall(workspace.id, tokens.access_token, { name: 'list_projects' })).resolves.toHaveProperty(
    'status',
    403,
  )
}

const revokeAccessWithRefresh = async ({ browser }: OAuthTestContext): Promise<void> => {
  /*
   * RFC 7009 §2.1: revoking a refresh token invalidates the access tokens issued
   * from the same grant. Without the cascade a user who clicks "disconnect" would
   * still be reachable for up to the access token's remaining lifetime.
   */
  const workspace = await seedWorkspace()
  const email = `cascade-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const user = await seedUser(email)
  await seedMember(workspace.id, user.id, 'member')

  const { tokens, clientId } = await connect(browser, { email, workspaceId: workspace.id })

  await expect(mcpCall(workspace.id, tokens.access_token, { name: 'list_projects' })).resolves.toHaveProperty(
    'status',
    200,
  )

  const revoked = await exchange({ token: tokens.refresh_token, client_id: clientId })

  expect(revoked.status).toBe(200)

  await expect(mcpCall(workspace.id, tokens.access_token, { name: 'list_projects' })).resolves.toHaveProperty(
    'status',
    401,
  )
}

const API_LIMIT = 5

const preserveGrantRateLimitAfterRotation = async ({ browser }: OAuthTestContext): Promise<void> => {
  expect.hasAssertions()

  const workspace = await seedWorkspace()
  const email = `limited-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const user = await seedUser(email)
  await seedMember(workspace.id, user.id, 'member')

  env.RATE_LIMIT_TEST_NOW_MS = globalThis.String(currentEpochMilliseconds())
  const { tokens, clientId } = await connect(browser, { email, workspaceId: workspace.id })
  await runIndexedInOrder(API_LIMIT, async (): Promise<void> => {
    await expect(mcpCall(workspace.id, tokens.access_token, { name: 'list_projects' })).resolves.toHaveProperty(
      'status',
      200,
    )
  })

  const refreshed = await exchange({
    grant_type: 'refresh_token',
    refresh_token: tokens.refresh_token,
    client_id: clientId,
  })

  expect(refreshed.status).toBe(200)

  const rotated = await refreshed.json<TokenResponse>()

  expect(rotated.access_token).not.toBe(tokens.access_token)
  await expect(mcpCall(workspace.id, rotated.access_token, { name: 'list_projects' })).resolves.toHaveProperty(
    'status',
    429,
  )

  env.RATE_LIMIT_TEST_NOW_MS = undefined

  /*
   * And the other direction: a second connector for the same person gets its own
   * budget, so one noisy client cannot lock the user out of the rest.
   */
  // The consent screen's own IP budget is 3 per window
  browser.clientIp = '203.0.113.251'
  const second = await connect(browser, { email, workspaceId: workspace.id })

  await expect(mcpCall(workspace.id, second.tokens.access_token, { name: 'list_projects' })).resolves.toHaveProperty(
    'status',
    200,
  )
}

describe('oauth authorization and grant lifecycle', () => {
  beforeEach<OAuthTestContext>(async (context) => {
    context.browser = await createOAuthBrowser()
  })

  describe("the token endpoint's failure modes", () => {
    test<OAuthTestContext>('replaying an authorization code revokes everything the grant produced', async (context) => {
      expect.hasAssertions()

      await revokeGrantOnCodeReplay(context)
    })

    test<OAuthTestContext>('rejects an authorization request that omits code_challenge_method', async ({ browser }) => {
      const { email, workspaceId } = await seedTokenMember()
      /*
       * RFC 7636 says an absent method means `plain`. OAuth 2.1 does not offer plain,
       * and the metadata document advertises S256 only, so this must be refused
       * rather than silently downgraded.
       */
      const jwt = await accessJwt(browser, email)
      const clientId = await seedOAuthClientId()
      const { challenge } = PKCE
      const url = new URL(authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` }))
      url.searchParams.delete('code_challenge_method')

      const res = await fetchNativeApi(url.toString(), {
        headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }),
        redirect: 'manual',
      })

      expect(res.status).toBe(302)
      expect(redirectLocation(res).searchParams.get('error')).toBe('invalid_request')
    })

    test<OAuthTestContext>('rejects a code exchanged with the wrong PKCE verifier', async (context) => {
      expect.hasAssertions()

      await rejectWrongVerifier(context)
    })
  })

  describe('the token endpoint is rate-limited', () => {
    test('429s once the per-IP limit is exceeded', async () => {
      /*
       * It never passes through Hono, so rateLimitMiddleware does not cover it — and
       * it is unauthenticated by definition, since public clients have no secret.
       * vite.config.ts sets RATE_LIMIT_AUTH_MAX=3 and setup.ts clears the counter
       * before each test, so the 4th request here is the first over the line.
       */
      expect.hasAssertions()

      const ip = '192.0.2.44'
      const body = { grant_type: 'authorization_code', code: 'nope', client_id: 'nope' }
      await runIndexedInOrder(3, async (): Promise<void> => {
        const exchangeResponse = await exchange(body, ip)

        expect(exchangeResponse.status).not.toBe(429)
      })

      await expect(exchange(body, ip)).resolves.toHaveProperty('status', 429)
    })
  })

  describe('a grant is only as live as the membership behind it (PROJ-658)', () => {
    test<OAuthTestContext>('stops working the moment the user is removed from the workspace', async (context) => {
      expect.hasAssertions()

      await enforceCurrentMembership(context)
    })

    test<OAuthTestContext>('revoking the refresh token takes the access token with it', async (context) => {
      expect.hasAssertions()

      await revokeAccessWithRefresh(context)
    })
  })

  describe('the request limiter keys on the grant, not the token (PROJ-658)', () => {
    // RATE_LIMIT_API_MAX in vite.config.ts.

    test<OAuthTestContext>("survives a token rotation, and does not spill onto the user's other grants", async (context) => {
      expect.hasAssertions()

      await preserveGrantRateLimitAfterRotation(context)
    })
  })
})
