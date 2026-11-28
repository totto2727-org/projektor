import { String } from 'effect'
import { beforeEach, describe, expect, test } from 'vite-plus/test'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedFixture, seedMember, seedUser, seedWorkspace } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import {
  HOST,
  CLIENT_REDIRECT,
  browserHeaders,
  accessJwt,
  authorizeUrl,
  connect,
  mcpCall,
  fetchConsentPage,
  createOAuthBrowser,
} from './oauth-flow-fixture.ts'
import type { OAuthTestContext, ConsentTestContext } from './oauth-flow-fixture.ts'

const omitUnusedRedirectOrigin = async ({ browser, consentFixture: { email } }: ConsentTestContext): Promise<void> => {
  /*
   * An error page carries no consent form, so widening its policy would grant
   * reach that nothing on the page needs.
   */
  const res = await fetchNativeApi(authorizeUrl({ challenge: 'x', clientId: 'nope' }), {
    headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': await accessJwt(browser, email) }),
  })
  const csp = res.headers.get('Content-Security-Policy')

  expect(res.status).not.toBe(200)
  expect(csp).toContain("form-action 'self';")
}

const requireConsentSecret = async ({
  browser,
  consentFixture: { email, workspaceId },
}: ConsentTestContext): Promise<void> => {
  /*
   * Without this the secret stringifies into the HMAC key as "undefined", which
   * is the same key on every deployment that skipped `wrangler secret put` — and
   * a forgeable consent token is a working CSRF against the one screen that
   * grants standing access.
   */
  const saved = env.JWT_SECRET
  env.JWT_SECRET = ''
  try {
    const res = await fetchConsentPage(browser, { email, workspaceId })
    expect(res.status).toBe(500)
    await expect(res.text()).resolves.toContain('JWT_SECRET')
  } finally {
    env.JWT_SECRET = saved
  }
}

const rejectCrossWorkspaceHeaders = async ({ browser }: OAuthTestContext): Promise<void> => {
  /*
   * The provider's audience check looks at the URL path, and workspaceMiddleware
   * resolves the workspace from X-Workspace-Slug in preference to that path. A
   * token for workspace A on /mcp/A carrying `X-Workspace-Slug: B` therefore
   * passes the audience check and lands in B — unless the grant's workspace is
   * also enforced independently, which is what tokenWorkspaceId is for.
   */
  const first = await seedWorkspace()
  const second = await seedWorkspace()
  const email = `confined-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const user = await seedUser(email)
  await seedMember(first.id, user.id, 'admin')
  await seedMember(second.id, user.id, 'admin')

  const { tokens } = await connect(browser, { email, workspaceId: first.id })

  const res = await fetchNativeApi(
    `${HOST}/mcp/${first.id}`,
    requestOptionsWithBody(
      'POST',
      {
        Authorization: `Bearer ${tokens.access_token}`,
        'Content-Type': 'application/json',
        'X-Workspace-Slug': second.slug,
      },
      JSON.stringify({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'list_projects', arguments: {} },
      }),
    ),
  )

  expect(res.status).toBe(403)
}

const acceptExistingApiToken = async (): Promise<void> => {
  /*
   * The regression this guards: declaring /mcp/ an apiRoute makes the provider
   * answer every request there itself, 401ing anything that is not one of its own
   * tokens. worker.ts only routes OAuth-shaped bearers into it for this reason.
   */
  const fixture = await seedFixture()
  const res = await mcpCall(fixture.workspace.id, fixture.token, { name: 'list_projects' })

  expect(res.status).toBe(200)
}

const challengeAnonymousMcpClient = async ({ browser }: OAuthTestContext): Promise<void> => {
  const fixture = await seedFixture()
  const res = await fetchNativeApi(
    `${HOST}/mcp/${fixture.workspace.id}`,
    requestOptionsWithBody(
      'POST',
      browserHeaders(browser, { 'Content-Type': 'application/json' }),
      JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'initialize' }),
    ),
  )

  expect(res.status).toBe(401)
  expect(res.headers.get('WWW-Authenticate')).toContain(
    `${HOST}/.well-known/oauth-protected-resource/mcp/${fixture.workspace.id}`,
  )
}

describe('oauth authorization and grant lifecycle', () => {
  beforeEach<OAuthTestContext>(async (context) => {
    context.browser = await createOAuthBrowser()
  })

  describe('hardening the consent screen itself', () => {
    beforeEach<ConsentTestContext>(async (context) => {
      const workspace = await seedWorkspace()
      const workspaceId = workspace.id
      const email = `hardening-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const user = await seedUser(email)
      await seedMember(workspaceId, user.id, 'member')
      context.consentFixture = { email, workspaceId }
    })

    test<ConsentTestContext>('cannot be framed, and its form cannot be retargeted', async ({
      browser,
      consentFixture: { email, workspaceId },
    }) => {
      /*
       * Clickjacking is the attack a consent screen exists to be protected from:
       * frame it invisibly under something the user wants to click and "Allow access"
       * gets pressed on their behalf.
       */
      const res = await fetchConsentPage(browser, { email, workspaceId })
      const csp = res.headers.get('Content-Security-Policy')

      expect(csp).toContain("frame-ancestors 'none'")
      expect(csp).toContain("form-action 'self'")
      expect(res.headers.get('X-Frame-Options')).toBe('DENY')
      expect(res.headers.get('Cache-Control')).toBe('no-store')
    })

    test<ConsentTestContext>("lets the approval reach the client's redirect origin, and nowhere else", async ({
      browser,
      consentFixture: { email, workspaceId },
    }) => {
      /* The form-action directive is enforced on the redirect the POST lands on, not just the URL
       * the form names. With 'self' alone the browser blocks the submission and
       * reports it against /oauth/authorize — which is same-origin, so the report
       * reads as a false positive while the connector flow is dead in every browser. */
      const consentResponse = await fetchConsentPage(browser, { email, workspaceId })
      const csp = consentResponse.headers.get('Content-Security-Policy')

      expect(csp).toContain(`form-action 'self' ${new URL(CLIENT_REDIRECT).origin}`)
      // The origin, not the callback path, and nothing wildcarded.
      expect(csp).not.toContain(CLIENT_REDIRECT)
      expect(csp).not.toContain('*')
    })

    test<ConsentTestContext>('does not name a redirect origin on a page with no form to submit', async (context) => {
      expect.hasAssertions()
      await omitUnusedRedirectOrigin(context)
    })

    test<ConsentTestContext>('refuses to process consent at all when JWT_SECRET is unset', async (context) => {
      expect.hasAssertions()
      await requireConsentSecret(context)
    })
  })

  describe('workspace confinement survives a header that says otherwise', () => {
    test<OAuthTestContext>('403s an OAuth token aimed at its own workspace but labelled as another', async (context) => {
      expect.hasAssertions()
      await rejectCrossWorkspaceHeaders(context)
    })
  })

  describe('existing credentials are untouched by the provider', () => {
    test('a pk_ API token still reaches the MCP endpoint', async () => {
      expect.hasAssertions()
      await acceptExistingApiToken()
    })

    test<OAuthTestContext>("an unauthenticated MCP request still gets projektor's own 401 challenge", async (context) => {
      expect.hasAssertions()
      await challengeAnonymousMcpClient(context)
    })
  })
})
