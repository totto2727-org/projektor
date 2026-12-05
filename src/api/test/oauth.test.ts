import { beforeEach, describe, expect, test } from 'vite-plus/test'

import { runIndexedInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedFixture, seedToken, seedWorkspace } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import {
  HOST,
  CLIENT_REDIRECT,
  ORCA_REDIRECT,
  browserHeaders,
  accessJwt,
  seedOAuthClientId,
  pkce,
  authorizeUrl,
  redirectLocation,
  exchange,
  registerClient,
  createOAuthBrowser,
} from './oauth-flow-fixture.ts'
import type { OAuthTestContext } from './oauth-flow-fixture.ts'

const rejectPublicViewerConsent = async ({ browser }: OAuthTestContext): Promise<void> => {
  /*
   * An instance running as a public demo has nobody who can authorize a
   * connector. Consenting as the shared viewer would hand every anonymous visitor
   * on the internet a token for the demo workspace.
   */
  env.PUBLIC_READ_ONLY = 'true'
  try {
    const { challenge } = await pkce()
    const clientId = await seedOAuthClientId()
    const res = await fetchNativeApi(authorizeUrl({ challenge, clientId }), {
      headers: browserHeaders(browser),
    })

    expect(res.status).toBe(403)
    await expect(res.text()).resolves.toContain('Sign-in required')
  } finally {
    env.PUBLIC_READ_ONLY = undefined
  }
}

const requireResource = async ({ browser }: OAuthTestContext): Promise<void> => {
  const jwt = await accessJwt(browser, 'resource-less@example.com')
  const clientId = await seedOAuthClientId()
  const { challenge } = await pkce()

  const res = await fetchNativeApi(authorizeUrl({ challenge, clientId }), {
    headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }),
    redirect: 'manual',
  })

  /*
   * Redirected, not rendered: the redirect_uri was validated by parseAuthRequest,
   * so the client gets a real OAuth error instead of a callback that never fires.
   */
  expect(res.status).toBe(302)
  const location = redirectLocation(res)
  expect(location.origin + location.pathname).toBe(CLIENT_REDIRECT)
  expect(location.searchParams.get('error')).toBe('invalid_target')
  expect(location.searchParams.get('state')).toBe('opaque-state')
  // RFC 9207 — advertised in the AS metadata, so it has to actually be emitted.
  expect(location.searchParams.get('iss')).toBe(HOST)
}

const rejectNonMcpResource = async ({ browser }: OAuthTestContext): Promise<void> => {
  const jwt = await accessJwt(browser, 'wrong-shape@example.com')
  const clientId = await seedOAuthClientId()
  const { challenge } = await pkce()

  const res = await fetchNativeApi(authorizeUrl({ clientId, challenge, resource: `${HOST}/api/projects` }), {
    headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }),
    redirect: 'manual',
  })

  expect(res.status).toBe(302)
  expect(redirectLocation(res).searchParams.get('error')).toBe('invalid_target')
}

const requireWorkspaceMembership = async ({ browser }: OAuthTestContext): Promise<void> => {
  const outsider = 'outsider@example.com'
  const other = await seedWorkspace()
  const jwt = await accessJwt(browser, outsider)
  const clientId = await seedOAuthClientId()
  const { challenge } = await pkce()

  const res = await fetchNativeApi(authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${other.id}` }), {
    headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }),
    redirect: 'manual',
  })

  /*
   * Rendered locally on purpose. Bouncing back with access_denied would tell the
   * client whether this user is a member of that workspace.
   */
  expect(res.status).toBe(403)
  await expect(res.text()).resolves.toContain('Workspace unavailable')
}

describe('oauth authorization and grant lifecycle', () => {
  beforeEach<OAuthTestContext>(async (context) => {
    context.browser = await createOAuthBrowser()
  })

  describe('dynamic client registration', () => {
    describe.each([
      { redirect_uris: [CLIENT_REDIRECT] },
      { redirect_uris: [ORCA_REDIRECT, CLIENT_REDIRECT] },
      { token_endpoint_auth_method: 'client_secret_basic' },
    ])('with registration metadata %j', (metadata) => {
      test<OAuthTestContext>('rejects metadata outside the public loopback flow', async ({ browser }) => {
        const response = await registerClient(browser, metadata)
        expect(response.status).toBe(400)
        await expect(response.json()).resolves.toMatchObject({ error: 'invalid_client_metadata' })
      })
    })

    test<OAuthTestContext>('rate limits anonymous registrations independently of token requests', async ({
      browser,
    }) => {
      expect.hasAssertions()
      await runIndexedInOrder(3, async (): Promise<void> => {
        const result = await registerClient(browser)
        expect(result.status).toBe(201)
      })
      const resolvedValue = await registerClient(browser)
      expect(resolvedValue.status).toBe(429)
      const response = await exchange(
        { grant_type: 'authorization_code', code: 'nope', client_id: 'nope' },
        browser.clientIp,
      )
      expect(response.status).toBe(401)
    })
  })

  describe('only a signed-in human reaches the consent screen', () => {
    test<OAuthTestContext>('401s an anonymous request', async ({ browser }) => {
      const { challenge } = await pkce()
      const clientId = await seedOAuthClientId()
      const res = await fetchNativeApi(authorizeUrl({ challenge, clientId }), {
        headers: browserHeaders(browser),
      })

      expect(res.status).toBe(401)
    })

    test('refuses an API token — a pk_ credential cannot mint an OAuth grant', async () => {
      /*
       * The escalation this blocks: a leaked read-scoped API token being spent on a
       * consent screen to obtain a longer-lived credential in the user's name.
       */
      const fixture = await seedFixture()
      const token = await seedToken(fixture.workspace.id, fixture.user.id)
      const { challenge } = await pkce()
      const clientId = await seedOAuthClientId()

      const res = await fetchNativeApi(
        authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${fixture.workspace.id}` }),
        { headers: { Authorization: `Bearer ${token}` } },
      )

      expect(res.status).toBe(403)
      await expect(res.text()).resolves.toContain('Sign-in required')
    })

    test<OAuthTestContext>('refuses the shared PUBLIC_READ_ONLY viewer', async (context) => {
      expect.hasAssertions()
      await rejectPublicViewerConsent(context)
    })
  })

  describe('the authorization request must name a workspace the user belongs to', () => {
    test<OAuthTestContext>('rejects a request with no resource parameter', async (context) => {
      expect.hasAssertions()
      await requireResource(context)
    })

    test<OAuthTestContext>('rejects a resource that is not an MCP endpoint', async (context) => {
      expect.hasAssertions()
      await rejectNonMcpResource(context)
    })

    test<OAuthTestContext>('refuses a workspace the signed-in user is not a member of', async (context) => {
      expect.hasAssertions()
      await requireWorkspaceMembership(context)
    })
  })
})
