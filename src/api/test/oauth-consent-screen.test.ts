import { String } from 'effect'
import { beforeEach, describe, expect, test } from 'vite-plus/test'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { seedMember, seedUser, seedWorkspace } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import {
  HOST,
  browserHeaders,
  accessJwt,
  seedOAuthClientId,
  pkce,
  authorizeUrl,
  consentTokenFrom,
  redirectLocation,
  postConsent,
  createOAuthBrowser,
} from './oauth-flow-fixture.ts'
import type { OAuthBrowser, OAuthTestContext } from './oauth-flow-fixture.ts'

type CsrfMemberData = Readonly<{
  email: string
  workspaceId: string
}>

const seedCsrfMember = async function seedCsrfMember(): Promise<CsrfMemberData> {
  const workspace = await seedWorkspace()
  const workspaceId = workspace.id
  const email = `csrf-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const user = await seedUser(email)
  await seedMember(workspaceId, user.id, 'member')
  return { email, workspaceId }
}

type ConsentMemberData = Readonly<{
  email: string
  jwt: string
  workspaceId: string
}>

const seedConsentMember = async function seedConsentMember(browser: OAuthBrowser): Promise<ConsentMemberData> {
  const workspace = await seedWorkspace()
  const workspaceId = workspace.id
  const email = `member-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const user = await seedUser(email)
  await seedMember(workspaceId, user.id, 'member')
  const jwt = await accessJwt(browser, email)
  return { email, jwt, workspaceId }
}

const acceptEphemeralLoopbackPort = async ({ browser }: OAuthTestContext): Promise<void> => {
  const { jwt, workspaceId } = await seedConsentMember(browser)
  // Claude Code registers one port and calls back on whatever it managed to bind.
  // Without the library's port-ignoring comparison this is where it breaks.
  const clientId = await seedOAuthClientId(['http://127.0.0.1:1/callback'])
  const { challenge } = await pkce()

  const res = await fetchNativeApi(
    authorizeUrl({
      clientId,
      challenge,
      resource: `${HOST}/mcp/${workspaceId}`,
      redirectUri: 'http://127.0.0.1:54321/callback',
    }),
    { headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }) },
  )

  expect(res.status).toBe(200)
}

const rejectUnregisteredRedirect = async ({ browser }: OAuthTestContext): Promise<void> => {
  const { jwt, workspaceId } = await seedConsentMember(browser)
  const clientId = await seedOAuthClientId()
  const { challenge } = await pkce()

  const res = await fetchNativeApi(
    authorizeUrl({
      clientId,
      challenge,
      resource: `${HOST}/mcp/${workspaceId}`,
      redirectUri: 'https://attacker.example/steal',
    }),
    { headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }), redirect: 'manual' },
  )

  /*
   * Rendered, never redirected — this is the open-redirect case, and the
   * unvalidated URI is exactly where an error bounce must not go.
   */
  expect(res.status).toBe(400)
  expect(res.headers.get('Location')).toBeNull()
}

const returnDenialToClient = async ({ browser }: OAuthTestContext): Promise<void> => {
  const { jwt, workspaceId } = await seedConsentMember(browser)
  const clientId = await seedOAuthClientId()
  const { challenge } = await pkce()
  const consentPage = await fetchNativeApi(
    authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` }),
    { headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }) },
  )

  const res = await postConsent(
    browser,
    { consent_token: consentTokenFrom(await consentPage.text()), decision: 'deny' },
    jwt,
  )

  expect(res.status).toBe(302)
  const location = redirectLocation(res)
  expect(location.searchParams.get('error')).toBe('access_denied')
  expect(location.searchParams.get('code')).toBeNull()
}

const rejectTamperedConsentToken = async ({ browser }: OAuthTestContext): Promise<void> => {
  const { email, workspaceId } = await seedCsrfMember()
  const jwt = await accessJwt(browser, email)
  const clientId = await seedOAuthClientId()
  const { challenge } = await pkce()
  const consentPage = await fetchNativeApi(
    authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` }),
    { headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }) },
  )
  const token = consentTokenFrom(await consentPage.text())
  const [body, sig] = token.split('.')

  /*
   * Same signature, different payload. Without the HMAC check this would consent
   * to whatever the altered payload says.
   */
  const forged = `${body.slice(0, -4)}AAAA.${sig}`
  await expect(postConsent(browser, { consent_token: forged, decision: 'approve' }, jwt)).resolves.toHaveProperty(
    'status',
    400,
  )
}

const rejectOtherUsersConsentToken = async ({ browser }: OAuthTestContext): Promise<void> => {
  const { email, workspaceId } = await seedCsrfMember()
  const jwt = await accessJwt(browser, email)
  const clientId = await seedOAuthClientId()
  const { challenge } = await pkce()
  const consentPage = await fetchNativeApi(
    authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` }),
    { headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }) },
  )
  const token = consentTokenFrom(await consentPage.text())

  const victim = `victim-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const victimUser = await seedUser(victim)
  await seedMember(workspaceId, victimUser.id, 'member')

  // An intact, correctly-signed token, presented by someone else's session.
  const res = await postConsent(
    browser,
    { consent_token: token, decision: 'approve' },
    await accessJwt(browser, victim),
  )
  expect(res.status).toBe(400)
}

const openConsentScreen = async (browser: OAuthBrowser, jwt: string, workspaceId: string): Promise<Response> => {
  const clientId = await seedOAuthClientId()
  const { challenge } = await pkce()

  return fetchNativeApi(authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` }), {
    headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }),
  })
}

describe('oauth authorization and grant lifecycle', () => {
  beforeEach<OAuthTestContext>(async (context) => {
    context.browser = await createOAuthBrowser()
  })

  describe('the consent screen', () => {
    test<OAuthTestContext>('names the workspace, the identity and the permissions being granted', async ({
      browser,
    }) => {
      const { email, jwt, workspaceId } = await seedConsentMember(browser)
      const res = await openConsentScreen(browser, jwt, workspaceId)
      const body = await res.text()

      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toContain('text/html')
      /*
       * PROJ-660: wrapped so Cloudflare's Email Address Obfuscation leaves it alone.
       * Rewritten, it becomes a placeholder plus a /cdn-cgi/ script this page's CSP
       * blocks, and the line naming the account being handed out reads as a redaction.
       */
      const labels = [
        `<!--email_off-->${email}<!--/email_off-->`,
        'Test Connector',
        'Read issues',
        'Create and change issues',
      ]
      expect(labels.filter((label) => !body.includes(label))).toStrictEqual([])
      /*
       * The footer has to wrap the long client_id and resource URLs, but `break-all`
       * does it to ordinary prose too — on a phone the sentence beside them breaks
       * mid-word. `anywhere` only breaks a token that cannot fit on its own.
       */
      expect(body).toContain('overflow-wrap:anywhere')
      expect(body).not.toContain('word-break:break-all')
    })

    test<OAuthTestContext>("warns when the client collects its response on the user's own machine", async ({
      browser,
    }) => {
      const { jwt, workspaceId } = await seedConsentMember(browser)
      // Claude Code's callback. Any local process can bind that port, so the
      // "application" is not something projektor can vouch for.
      const clientId = await seedOAuthClientId(['http://127.0.0.1:8976/callback'])
      const { challenge } = await pkce()

      const res = await fetchNativeApi(
        authorizeUrl({
          clientId,
          challenge,
          resource: `${HOST}/mcp/${workspaceId}`,
          redirectUri: 'http://127.0.0.1:8976/callback',
        }),
        { headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }) },
      )

      await expect(res.text()).resolves.toContain('your own machine')
    })

    test<OAuthTestContext>('matches a loopback callback on a different ephemeral port (RFC 8252 §7.3)', async (context) => {
      expect.hasAssertions()
      await acceptEphemeralLoopbackPort(context)
    })

    test<OAuthTestContext>('refuses a redirect_uri the client never registered', async (context) => {
      expect.hasAssertions()
      await rejectUnregisteredRedirect(context)
    })

    test<OAuthTestContext>('declining tells the client instead of leaving it waiting', async (context) => {
      expect.hasAssertions()
      await returnDenialToClient(context)
    })
  })

  describe('the consent POST cannot be forged or replayed', () => {
    test<OAuthTestContext>('rejects a POST with no consent token', async ({ browser }) => {
      const { email } = await seedCsrfMember()
      /*
       * The CSRF case: another site can make the browser POST here with its cookies,
       * but it cannot produce this field.
       */
      const res = await postConsent(
        browser,
        { consent_token: '', decision: 'approve' },
        await accessJwt(browser, email),
      )
      expect(res.status).toBe(400)
    })

    test<OAuthTestContext>('rejects a tampered consent token', async (context) => {
      expect.hasAssertions()
      await rejectTamperedConsentToken(context)
    })

    test<OAuthTestContext>('rejects a consent token issued to a different user', async (context) => {
      expect.hasAssertions()
      await rejectOtherUsersConsentToken(context)
    })
  })
})
