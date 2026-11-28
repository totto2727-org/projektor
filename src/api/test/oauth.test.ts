import { String, Predicate } from 'effect'
import { assert, beforeEach, describe, expect, test } from 'vite-plus/test'

import { relyingPartyHost } from '#commands/oauth.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochMilliseconds, currentEpochSeconds } from '#contracts/time.ts'
import { purgeExpiredOAuthData } from '#core/api/maintenance.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runIndexedInOrder, runTestEffect } from '#tests/run-effect.ts'

import { env, resetCoreAuthCaches } from './fixture-api.ts'
import { seedFixture, seedMember, seedToken, seedUser, seedWorkspace } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody, stringifyOrderedFields } from './native-fetch.ts'

/*
 * PROJ-656/657: the OAuth 2.1 authorization code flow, end to end.
 *
 * These tests drive the real provider, not a stand-in: a browser session consents, the
 * client exchanges the code with a PKCE verifier, and the resulting access token is
 * used against the MCP endpoint. What they are guarding is the seam between the OAuth
 * library and projektor — who may consent, which workspace a grant is bound to, and
 * whether that binding actually holds when the token is spent somewhere else.
 */

const HOST = 'https://projektor.example.com'
const CLIENT_REDIRECT = 'https://claude.ai/api/mcp/auth_callback'
// Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
const ORCA_REDIRECT = 'http://127.0.0.1:40927/callback'

/*
 * The rate limiter is IP-keyed for requests with no bearer token, and
 * vite.config.ts sets RATE_LIMIT_AUTH_MAX=3. A whole authorization flow is more
 * than three such requests, so each test gets its own bucket.
 */
interface OAuthBrowser {
  clientIp: string
  signingKey: CryptoKey
}
const browserHeaders = function browserHeaders(
  browser: OAuthBrowser,
  extra: Record<string, string> = {},
): Record<string, string> {
  return { 'CF-Connecting-IP': browser.clientIp, ...extra }
}

/*
 * ---------------------------------------------------------------------------
 * A Cloudflare Access session. The consent screen is deliberately unreachable by
 * any credential except a signed-in human, so every happy-path test needs one.
 * ---------------------------------------------------------------------------
 */

const CF_DOMAIN = 'test-oauth.example.com'
const CF_AUDIENCE = 'oauth-test-audience'

const b64url = function b64url(bytes: Uint8Array): string {
  return btoa(globalThis.String.fromCodePoint(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

const installAccessKeys = async function installAccessKeys(): Promise<CryptoKey> {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )
  await resetCoreAuthCaches()
  env.CF_ACCESS_TEAM_DOMAIN = CF_DOMAIN
  env.CF_ACCESS_AUDIENCE = CF_AUDIENCE
  await env.KV.put('cf-access-certs', JSON.stringify([await crypto.subtle.exportKey('jwk', pair.publicKey)]))
  return pair.privateKey
}

const accessJwt = async function accessJwt(browser: OAuthBrowser, email: string): Promise<string> {
  const part = (fields: Parameters<typeof stringifyOrderedFields>[0]): string =>
    b64url(new TextEncoder().encode(stringifyOrderedFields(fields)))
  const header = part([
    ['alg', 'RS256'],
    ['typ', 'JWT'],
  ])
  const body = part([
    ['exp', currentEpochSeconds() + 3600],
    ['aud', CF_AUDIENCE],
    ['iss', `https://${CF_DOMAIN}`],
    ['email', email],
  ])
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    browser.signingKey,
    new TextEncoder().encode(`${header}.${body}`),
  )
  return `${header}.${body}.${b64url(new Uint8Array(sig))}`
}

/*
 * ---------------------------------------------------------------------------
 * A registered OAuth client, written straight into OAUTH_KV.
 *
 * The provider only exposes createClient through OAuthHelpers, which exists inside a
 * request it is handling — there is no way to register a client from out here. Writing
 * the record directly couples these tests to the library's storage layout (`client:<id>`
 * holding a ClientInfo), which is the smaller of two evils: the alternative is a CIMD
 * client, whose registration is an outbound HTTPS fetch of a metadata document that no
 * test runtime can serve.
 * ---------------------------------------------------------------------------
 */

const seedOAuthClientId = async function seedOAuthClientId(
  redirectUris: string[] = [CLIENT_REDIRECT],
): Promise<string> {
  /*
   * Opaque, i.e. a DCR-registered client. A CIMD client's id is an HTTPS URL the
   * provider fetches over the network, which is not seedable from a test.
   */
  const clientId = `test-client-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`
  await env.OAUTH_KV.put(
    `client:${clientId}`,
    stringifyOrderedFields([
      ['clientId', clientId],
      ['redirectUris', redirectUris],
      ['clientName', 'Test Connector'],
      ['grantTypes', ['authorization_code', 'refresh_token']],
      ['responseTypes', ['code']],
      ['registrationDate', currentEpochSeconds()],
      /*
       * Public client: no secret, PKCE is the only proof of possession. This is
       * what Claude is, and what the metadata document advertises via
       * token_endpoint_auth_methods_supported: ["none"].
       */
      ['tokenEndpointAuthMethod', 'none'],
    ]),
  )
  return clientId
}

const pkce = async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return { verifier, challenge: b64url(new Uint8Array(digest)) }
}

const authorizeUrl = function authorizeUrl(
  opts: Readonly<{
    clientId: string
    resource?: string
    scope?: string
    challenge: string
    redirectUri?: string
    state?: string
  }>,
): string {
  const url = new URL(`${HOST}/oauth/authorize`)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', opts.clientId)
  url.searchParams.set('redirect_uri', opts.redirectUri ?? CLIENT_REDIRECT)
  url.searchParams.set('state', opts.state ?? 'opaque-state')
  url.searchParams.set('code_challenge', opts.challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  if (Predicate.isNotNullish(opts.scope)) {
    url.searchParams.set('scope', opts.scope)
  }
  if (Predicate.isNotNullish(opts.resource)) {
    url.searchParams.set('resource', opts.resource)
  }
  return url.toString()
}

/**
 * The hidden signed field the consent form carries.
 *
 * @param {string} html The HTML returned by the consent endpoint.
 * @returns {string} The signed consent token rendered by the form.
 */
const consentTokenFrom = function consentTokenFrom(html: string): string {
  const match = /name="consent_token" value="(?<token>[^"]+)"/u.exec(html)
  assert.isNotNull(match, 'consent screen did not render a consent_token')
  return match[1]
}

const redirectLocation = function redirectLocation(response: Response): URL {
  const location = response.headers.get('Location')
  assert.isNotNull(location)
  return new URL(location)
}

const postConsent = async function postConsent(
  browser: OAuthBrowser,
  form: { consent_token: string; decision: string },
  jwt: string,
): Promise<Response> {
  return fetchNativeApi(`${HOST}/oauth/authorize`, {
    method: 'POST',
    headers: browserHeaders(browser, {
      'Cf-Access-Jwt-Assertion': jwt,
      'Content-Type': 'application/x-www-form-urlencoded',
    }),
    body: new URLSearchParams(form).toString(),
    redirect: 'manual',
  })
}

/*
 * The token endpoint has its own IP-keyed bound (it is served by the provider and never
 * reaches Hono's limiter), and the test limit is 3. Each call presents a fresh address
 * so a multi-step flow is not throttled by a control that has its own test below.
 */
const exchange = async function exchange(body: Record<string, string>, ip?: string): Promise<Response> {
  const requestUrl = `${HOST}/oauth/token`
  const requestOptions = requestOptionsWithBody(
    'POST',
    {
      'CF-Connecting-IP': ip ?? `198.51.100.${Math.floor(Math.random() * 250) + 1}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    new URLSearchParams(body).toString(),
  )
  return fetchNativeApi(requestUrl, requestOptions)
}

// Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
const registerClient = async function registerClient(
  browser: OAuthBrowser,
  metadata: Record<string, unknown> = {},
): Promise<Response> {
  return fetchNativeApi(
    `${HOST}/oauth/register`,
    requestOptionsWithBody(
      'POST',
      browserHeaders(browser, { 'Content-Type': 'application/json' }),
      JSON.stringify({
        client_name: 'Orca',
        redirect_uris: [ORCA_REDIRECT],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        ...metadata,
      }),
    ),
  )
}

interface TokenResponse {
  access_token: string
  refresh_token: string
  token_type: string
  expires_in: number
  scope?: string
}

const authorizationCode = function authorizationCode(approved: Response, redirectUri: string): string {
  const callback = redirectLocation(approved)
  const code = callback.searchParams.get('code')
  assert(isNonEmptyText(code))
  // Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
  expect(`${callback.origin}${callback.pathname}`).toBe(redirectUri)
  expect(callback.searchParams.get('state')).toBe('opaque-state')
  expect(callback.searchParams.get('iss')).toBe(HOST)
  return code
}

interface ConnectionOptions {
  email: string
  workspaceId: string
  scope?: string
  // Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
  clientId?: string
  redirectUris?: string[]
  redirectUri?: string
}

/**
 * Consent and exchange in one go — the whole flow a connector performs.
 *
 * @param {OAuthBrowser} browser The browser address and signing key for the flow.
 * @param {{ email: string; workspaceId: string; scope?: string; clientId?: string; redirectUris?: string[]; redirectUri?: string }} opts
 *   The caller identity, target workspace, and optional OAuth client settings.
 * @returns {Promise<{ tokens: TokenResponse; clientId: string; resource: string }>} The issued tokens, client ID, and selected MCP resource.
 */
const connect = async function connect(
  browser: OAuthBrowser,
  opts: ConnectionOptions,
): Promise<{ tokens: TokenResponse; clientId: string; resource: string }> {
  const jwt = await accessJwt(browser, opts.email)
  // Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
  const clientId = opts.clientId ?? (await seedOAuthClientId(opts.redirectUris))
  const { verifier, challenge } = await pkce()
  const resource = `${HOST}/mcp/${opts.workspaceId}`

  const consentPage = await fetchNativeApi(
    authorizeUrl({
      clientId,
      resource,
      scope: opts.scope,
      challenge,
      redirectUri: opts.redirectUri,
    }),
    { headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }) },
  )
  expect(consentPage.status).toBe(200)

  const approved = await postConsent(
    browser,
    { consent_token: consentTokenFrom(await consentPage.text()), decision: 'approve' },
    jwt,
  )
  expect(approved.status).toBe(302)

  // Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
  const code = authorizationCode(approved, opts.redirectUri ?? CLIENT_REDIRECT)

  const res = await exchange({
    grant_type: 'authorization_code',
    code,
    redirect_uri: opts.redirectUri ?? CLIENT_REDIRECT,
    client_id: clientId,
    code_verifier: verifier,
    resource,
  })
  expect(res.status).toBe(200)
  return { tokens: await res.json<TokenResponse>(), clientId, resource }
}

const mcpCall = async function mcpCall(
  workspaceId: string,
  token: string,
  name: string,
  args: unknown = {},
): Promise<Response> {
  return fetchNativeApi(
    `${HOST}/mcp/${workspaceId}`,
    requestOptionsWithBody(
      'POST',
      { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      stringifyOrderedFields([
        ['jsonrpc', '2.0'],
        ['id', 1],
        ['method', 'tools/call'],
        ['params', { name, arguments: args }],
      ]),
    ),
  )
}

const seedWorkspaceOwner = async function seedWorkspaceOwner(prefix: string): Promise<{
  workspace: Awaited<ReturnType<typeof seedWorkspace>>
  user: Awaited<ReturnType<typeof seedUser>>
  email: string
}> {
  const workspace = await seedWorkspace()
  const email = `${prefix}-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const user = await seedUser(email)
  await seedMember(workspace.id, user.id, 'owner')
  return { workspace, user, email }
}

interface ConsentFixture {
  email: string
  workspaceId: string
}

interface OAuthTestContext {
  browser: OAuthBrowser
}
interface ConsentTestContext extends OAuthTestContext {
  consentFixture: ConsentFixture
}

const fetchConsentPage = async function fetchConsentPage(
  browser: OAuthBrowser,
  { email, workspaceId }: ConsentFixture,
): Promise<Response> {
  const clientId = await seedOAuthClientId()
  const { challenge } = await pkce()
  return fetchNativeApi(authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` }), {
    headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': await accessJwt(browser, email) }),
  })
}

describe('oauth authorization and grant lifecycle', () => {
  beforeEach<OAuthTestContext>(async (context) => {
    const clientIp = `203.0.113.${Math.floor(Math.random() * 200) + 10}`
    const signingKey = await installAccessKeys()
    context.browser = { clientIp, signingKey }
  })

  // Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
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

    test<OAuthTestContext>('refuses the shared PUBLIC_READ_ONLY viewer', async ({ browser }) => {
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
        env.PUBLIC_READ_ONLY = undefined as unknown as string
      }
    })
  })

  describe('the authorization request must name a workspace the user belongs to', () => {
    test<OAuthTestContext>('rejects a request with no resource parameter', async ({ browser }) => {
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
    })

    test<OAuthTestContext>('rejects a resource that is not an MCP endpoint', async ({ browser }) => {
      const jwt = await accessJwt(browser, 'wrong-shape@example.com')
      const clientId = await seedOAuthClientId()
      const { challenge } = await pkce()

      const res = await fetchNativeApi(authorizeUrl({ clientId, challenge, resource: `${HOST}/api/projects` }), {
        headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }),
        redirect: 'manual',
      })

      expect(res.status).toBe(302)
      expect(redirectLocation(res).searchParams.get('error')).toBe('invalid_target')
    })

    test<OAuthTestContext>('refuses a workspace the signed-in user is not a member of', async ({ browser }) => {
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
    })
  })

  describe('the consent screen', () => {
    type TestData = Readonly<{
      email: string
      jwt: string
      workspaceId: string
    }>

    const seedTestData = async function seedTestData(browser: OAuthBrowser): Promise<TestData> {
      const workspace = await seedWorkspace()
      const workspaceId = workspace.id
      const email = `member-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const user = await seedUser(email)
      await seedMember(workspaceId, user.id, 'member')
      const jwt = await accessJwt(browser, email)
      return { email, jwt, workspaceId }
    }

    test<OAuthTestContext>('names the workspace, the identity and the permissions being granted', async ({
      browser,
    }) => {
      const { email, jwt, workspaceId } = await seedTestData(browser)
      const clientId = await seedOAuthClientId()
      const { challenge } = await pkce()

      const res = await fetchNativeApi(authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` }), {
        headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }),
      })
      const body = await res.text()

      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toContain('text/html')
      /*
       * PROJ-660: wrapped so Cloudflare's Email Address Obfuscation leaves it alone.
       * Rewritten, it becomes a placeholder plus a /cdn-cgi/ script this page's CSP
       * blocks, and the line naming the account being handed out reads as a redaction.
       */
      expect(body).toContain(`<!--email_off-->${email}<!--/email_off-->`)
      expect(body).toContain('Test Connector')
      expect(body).toContain('Read issues')
      expect(body).toContain('Create and change issues')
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
      const { jwt, workspaceId } = await seedTestData(browser)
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

    test<OAuthTestContext>('matches a loopback callback on a different ephemeral port (RFC 8252 §7.3)', async ({
      browser,
    }) => {
      const { jwt, workspaceId } = await seedTestData(browser)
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
    })

    test<OAuthTestContext>('refuses a redirect_uri the client never registered', async ({ browser }) => {
      const { jwt, workspaceId } = await seedTestData(browser)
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
    })

    test<OAuthTestContext>('declining tells the client instead of leaving it waiting', async ({ browser }) => {
      const { jwt, workspaceId } = await seedTestData(browser)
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
    })
  })

  describe('the consent POST cannot be forged or replayed', () => {
    type TestData = Readonly<{
      email: string
      workspaceId: string
    }>

    const seedTestData = async function seedTestData(): Promise<TestData> {
      const workspace = await seedWorkspace()
      const workspaceId = workspace.id
      const email = `csrf-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const user = await seedUser(email)
      await seedMember(workspaceId, user.id, 'member')
      return { email, workspaceId }
    }

    test<OAuthTestContext>('rejects a POST with no consent token', async ({ browser }) => {
      const { email } = await seedTestData()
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

    test<OAuthTestContext>('rejects a tampered consent token', async ({ browser }) => {
      const { email, workspaceId } = await seedTestData()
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
    })

    test<OAuthTestContext>('rejects a consent token issued to a different user', async ({ browser }) => {
      const { email, workspaceId } = await seedTestData()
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
    })
  })

  describe('the issued token is bound to the workspace it was granted for', () => {
    type TestData = Readonly<{
      email: string
      workspaceId: string
    }>

    const seedTestData = async function seedTestData(): Promise<TestData> {
      const workspace = await seedWorkspace()
      const workspaceId = workspace.id
      const email = `grantee-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const user = await seedUser(email)
      await seedMember(workspaceId, user.id, 'admin')
      return { email, workspaceId }
    }

    // Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
    test<OAuthTestContext>('registers Orca and completes consent, the loopback callback and an MCP call', async ({
      browser,
    }) => {
      const { email, workspaceId } = await seedTestData()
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
      // `<userId>:<grantId>:<secret>` — the shape worker.ts's dispatcher keys on.
      expect(tokens.access_token.split(':')).toHaveLength(3)

      const res = await mcpCall(workspaceId, tokens.access_token, 'list_projects')
      expect(res.status).toBe(200)
      await expect(res.json<{ error?: unknown }>()).resolves.not.toHaveProperty('error')
    })

    test<OAuthTestContext>("refuses the same token against another workspace's MCP endpoint", async ({ browser }) => {
      const { email, workspaceId } = await seedTestData()
      /*
       * The whole point of RFC 8707 audience binding. The grant names one workspace;
       * spending it anywhere else must fail, even though the user is a real member of
       * this second workspace too.
       */
      const second = await seedWorkspace()
      const user = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>()
      await seedMember(second.id, (user as { id: string }).id, 'admin')

      const { tokens } = await connect(browser, { email, workspaceId })
      const res = await mcpCall(second.id, tokens.access_token, 'list_projects')

      expect(res.status).toBe(401)
    })

    test<OAuthTestContext>('grants only the scopes that were asked for', async ({ browser }) => {
      const { email, workspaceId } = await seedTestData()
      const { tokens } = await connect(browser, { email, scope: 'projektor:read', workspaceId })

      await expect(mcpCall(workspaceId, tokens.access_token, 'list_projects')).resolves.toHaveProperty('status', 200)

      const write = await mcpCall(workspaceId, tokens.access_token, 'create_project', {
        key: 'NOPE',
        name: 'nope',
      })
      expect(write.status).toBe(403)
      expect(write.headers.get('WWW-Authenticate')).toContain('insufficient_scope')
    })

    test<OAuthTestContext>('rotates the refresh token, keeping exactly one generation alive', async ({ browser }) => {
      const { email, workspaceId } = await seedTestData()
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
    })

    test<OAuthTestContext>('revokes a token at the endpoint the discovery document advertises', async ({ browser }) => {
      const { email, workspaceId } = await seedTestData()
      /*
       * The AS metadata names the token endpoint as revocation_endpoint. If that ever
       * drifts to a path nothing serves, the SPA fallback answers 200 and a client
       * reports a token revoked that is still live.
       */
      const { tokens, clientId } = await connect(browser, { email, workspaceId })

      const revoked = await exchange({ token: tokens.access_token, client_id: clientId })
      expect(revoked.status).toBe(200)

      await expect(mcpCall(workspaceId, tokens.access_token, 'list_projects')).resolves.toHaveProperty('status', 401)
    })
  })

  describe('an OAuth grant cannot mint a personal access token (PROJ-903)', () => {
    test<OAuthTestContext>('handles POST /auth/tokens with an OAuth access token is refused and mints nothing', async ({
      browser,
    }) => {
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
    })
  })

  describe('an OAuth grant cannot mint or revoke a workspace token (PROJ-917)', () => {
    test<OAuthTestContext>('handles POST /api/workspaces/:slug/tokens with an OAuth access token is refused', async ({
      browser,
    }) => {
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
    })

    test<OAuthTestContext>('handles DELETE /api/workspaces/:slug/tokens/:id with an OAuth access token is refused', async ({
      browser,
    }) => {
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
    })
  })

  describe("the token endpoint's failure modes", () => {
    type TestData = Readonly<{
      email: string
      workspaceId: string
    }>

    const seedTestData = async function seedTestData(): Promise<TestData> {
      const workspace = await seedWorkspace()
      const workspaceId = workspace.id
      const email = `token-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const user = await seedUser(email)
      await seedMember(workspaceId, user.id, 'member')
      return { email, workspaceId }
    }

    test<OAuthTestContext>('replaying an authorization code revokes everything the grant produced', async ({
      browser,
    }) => {
      const { email, workspaceId } = await seedTestData()
      /*
       * OAuth 2.1's response to a stolen code: a second presentation means either the
       * client or an attacker is replaying, and the safe reading is that the code
       * leaked. Both parties lose the grant rather than one of them keeping it.
       */
      const jwt = await accessJwt(browser, email)
      const clientId = await seedOAuthClientId()
      const { verifier, challenge } = await pkce()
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
      await expect(mcpCall(workspaceId, tokens.access_token, 'list_projects')).resolves.toHaveProperty('status', 401)
    })

    test<OAuthTestContext>('rejects an authorization request that omits code_challenge_method', async ({ browser }) => {
      const { email, workspaceId } = await seedTestData()
      /*
       * RFC 7636 says an absent method means `plain`. OAuth 2.1 does not offer plain,
       * and the metadata document advertises S256 only, so this must be refused
       * rather than silently downgraded.
       */
      const jwt = await accessJwt(browser, email)
      const clientId = await seedOAuthClientId()
      const { challenge } = await pkce()
      const url = new URL(authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` }))
      url.searchParams.delete('code_challenge_method')

      const res = await fetchNativeApi(url.toString(), {
        headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }),
        redirect: 'manual',
      })

      expect(res.status).toBe(302)
      expect(redirectLocation(res).searchParams.get('error')).toBe('invalid_request')
    })

    test<OAuthTestContext>('rejects a code exchanged with the wrong PKCE verifier', async ({ browser }) => {
      const { email, workspaceId } = await seedTestData()
      const jwt = await accessJwt(browser, email)
      const clientId = await seedOAuthClientId()
      const { challenge } = await pkce()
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
      const { verifier: unrelatedVerifier } = await pkce()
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
    test<OAuthTestContext>('stops working the moment the user is removed from the workspace', async ({ browser }) => {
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
      await expect(mcpCall(workspace.id, tokens.access_token, 'list_projects')).resolves.toHaveProperty('status', 200)

      await env.DB.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
        .bind(workspace.id, user.id)
        .run()

      await expect(mcpCall(workspace.id, tokens.access_token, 'list_projects')).resolves.toHaveProperty('status', 403)
    })

    test<OAuthTestContext>('revoking the refresh token takes the access token with it', async ({ browser }) => {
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
      await expect(mcpCall(workspace.id, tokens.access_token, 'list_projects')).resolves.toHaveProperty('status', 200)

      const revoked = await exchange({ token: tokens.refresh_token, client_id: clientId })
      expect(revoked.status).toBe(200)

      await expect(mcpCall(workspace.id, tokens.access_token, 'list_projects')).resolves.toHaveProperty('status', 401)
    })
  })

  describe('the request limiter keys on the grant, not the token (PROJ-658)', () => {
    // RATE_LIMIT_API_MAX in vite.config.ts.
    const API_LIMIT = 5

    test<OAuthTestContext>("survives a token rotation, and does not spill onto the user's other grants", async ({
      browser,
    }) => {
      expect.hasAssertions()
      const workspace = await seedWorkspace()
      const email = `limited-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const user = await seedUser(email)
      await seedMember(workspace.id, user.id, 'member')

      env.RATE_LIMIT_TEST_NOW_MS = globalThis.String(currentEpochMilliseconds())
      const { tokens, clientId } = await connect(browser, { email, workspaceId: workspace.id })
      await runIndexedInOrder(API_LIMIT, async (): Promise<void> => {
        await expect(mcpCall(workspace.id, tokens.access_token, 'list_projects')).resolves.toHaveProperty('status', 200)
      })

      const refreshed = await exchange({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: clientId,
      })
      expect(refreshed.status).toBe(200)
      const rotated = await refreshed.json<TokenResponse>()
      expect(rotated.access_token).not.toBe(tokens.access_token)
      await expect(mcpCall(workspace.id, rotated.access_token, 'list_projects')).resolves.toHaveProperty('status', 429)
      env.RATE_LIMIT_TEST_NOW_MS = undefined

      /*
       * And the other direction: a second connector for the same person gets its own
       * budget, so one noisy client cannot lock the user out of the rest.
       */
      // The consent screen's own IP budget is 3 per window
      browser.clientIp = '203.0.113.251'
      const second = await connect(browser, { email, workspaceId: workspace.id })
      await expect(mcpCall(workspace.id, second.tokens.access_token, 'list_projects')).resolves.toHaveProperty(
        'status',
        200,
      )
    })
  })

  describe('settings lists and withdraws connectors (PROJ-659)', () => {
    const settings = async function settings(
      browser: OAuthBrowser,
      slug: string,
      jwt: string,
      path = '',
      init: RequestInit = {},
    ): Promise<Response> {
      return fetchNativeApi(`${HOST}/api/workspaces/${slug}/connectors${path}`, {
        ...init,
        headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt, 'X-Workspace-Slug': slug }),
      })
    }

    test<OAuthTestContext>('shows the grant by the host of its client_id, not a name the client chose', async ({
      browser,
    }) => {
      const workspace = await seedWorkspace()
      const email = `settings-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const user = await seedUser(email)
      await seedMember(workspace.id, user.id, 'member')

      const { clientId } = await connect(browser, {
        email,
        workspaceId: workspace.id,
        scope: 'projektor:read',
      })

      browser.clientIp = '203.0.113.240'
      const res = await settings(browser, workspace.slug, await accessJwt(browser, email))
      expect(res.status).toBe(200)
      const grants = await res.json<{ id: string; client: string; clientId: string; scopes: string[] }[]>()
      expect(grants).toHaveLength(1)
      expect(grants[0].clientId).toBe(clientId)
      expect(grants[0].scopes).toStrictEqual(['projektor:read'])
      /*
       * This client's id is opaque, so it is shown verbatim. A CIMD client's id is a
       * URL, and only its host is shown — never the client_name, which the client
       * asserts about itself and nothing verifies.
       */
      expect(grants[0].client).toBe(clientId)
      expect(relyingPartyHost('https://claude.ai/.well-known/oauth-client')).toBe('claude.ai')
    })

    /*
     * PROJ-660. The library stamps expiresAt when the code is redeemed, so an abandoned
     * consent leaves a grant with none. Listing it would tell the user an application is
     * connected when it holds no credential, and the Disconnect beside it withdraws
     * nothing. This also pins the assumption the filter rests on: a grant that did
     * complete always has an expiry, because refreshTokenTTL is left at its default.
     */
    test<OAuthTestContext>('hides a consent the client never came back to redeem', async ({ browser }) => {
      const workspace = await seedWorkspace()
      const email = `abandoned-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const user = await seedUser(email)
      await seedMember(workspace.id, user.id, 'member')

      const jwt = await accessJwt(browser, email)
      const clientId = await seedOAuthClientId()
      const { challenge } = await pkce()
      const consentPage = await fetchNativeApi(
        authorizeUrl({ clientId, resource: `${HOST}/mcp/${workspace.id}`, challenge }),
        { headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }) },
      )
      const approved = await postConsent(
        browser,
        { consent_token: consentTokenFrom(await consentPage.text()), decision: 'approve' },
        jwt,
      )
      expect(approved.status).toBe(302)

      browser.clientIp = '203.0.113.244'
      const settingsResponse = await settings(browser, workspace.slug, jwt)
      await expect(settingsResponse.json()).resolves.toStrictEqual([])

      browser.clientIp = '203.0.113.245'
      await connect(browser, { email, workspaceId: workspace.id })
      browser.clientIp = '203.0.113.246'
      const grantsResponse = await settings(browser, workspace.slug, jwt)
      const grants = await grantsResponse.json<{ expiresAt: number }[]>()
      expect(grants).toHaveLength(1)
      expect(grants[0].expiresAt).toBeGreaterThan(currentEpochSeconds())
    })

    test<OAuthTestContext>('withdrawing a connector kills its token on the next request', async ({ browser }) => {
      const workspace = await seedWorkspace()
      const email = `withdraw-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const user = await seedUser(email)
      await seedMember(workspace.id, user.id, 'member')

      const { tokens } = await connect(browser, { email, workspaceId: workspace.id })
      await expect(mcpCall(workspace.id, tokens.access_token, 'list_projects')).resolves.toHaveProperty('status', 200)

      browser.clientIp = '203.0.113.241'
      const jwt = await accessJwt(browser, email)
      const listed = await settings(browser, workspace.slug, jwt)
      const [grant] = await listed.json<{ id: string }[]>()

      const revoked = await settings(browser, workspace.slug, jwt, `/${grant.id}`, { method: 'DELETE' })
      expect(revoked.status).toBe(200)

      /*
       * No cache extends a revoked grant: middleware/auth.ts caches the *user*, but the
       * grant lookup that produces the props is per-request, in the provider.
       */
      await expect(mcpCall(workspace.id, tokens.access_token, 'list_projects')).resolves.toHaveProperty('status', 401)
      const settingsResponse = await settings(browser, workspace.slug, jwt)
      await expect(settingsResponse.json()).resolves.toStrictEqual([])
    })

    test<OAuthTestContext>("keeps grants for another workspace off this workspace's page, and out of its reach", async ({
      browser,
    }) => {
      const email = `two-ws-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const user = await seedUser(email)
      const first = await seedWorkspace()
      const second = await seedWorkspace()
      await seedMember(first.id, user.id, 'member')
      await seedMember(second.id, user.id, 'member')

      await connect(browser, { email, workspaceId: second.id })

      browser.clientIp = '203.0.113.242'
      const jwt = await accessJwt(browser, email)
      const listed = await settings(browser, second.slug, jwt)
      const [grant] = await listed.json<{ id: string }[]>()
      expect(isNonEmptyText(grant.id)).toBe(true)

      const settingsResponse = await settings(browser, first.slug, jwt)
      await expect(settingsResponse.json()).resolves.toStrictEqual([])
      /*
       * Revoking it from the wrong workspace would disconnect a client this page never
       * showed the user.
       */
      const crossed = await settings(browser, first.slug, jwt, `/${grant.id}`, { method: 'DELETE' })
      expect(crossed.status).toBe(404)
    })

    test<OAuthTestContext>('refuses the shared PUBLIC_READ_ONLY viewer outright', async ({ browser }) => {
      /*
       * Not "returns an empty list": the shared viewer is one identity for every
       * anonymous visitor, so "your connectors" has no meaning for it. It cannot
       * consent today, which makes the list empty anyway — this asserts the endpoint
       * does not rely on that.
       */
      const workspace = await seedWorkspace()
      env.PUBLIC_READ_ONLY = 'true'
      try {
        const res = await fetchNativeApi(`${HOST}/api/workspaces/${workspace.slug}/connectors`, {
          headers: browserHeaders(browser, { 'X-Workspace-Slug': workspace.slug }),
        })
        expect(res.status).toBe(403)
      } finally {
        env.PUBLIC_READ_ONLY = undefined as unknown as string
      }
    })

    test<OAuthTestContext>("does not show one member's connectors to another", async ({ browser }) => {
      const workspace = await seedWorkspace()
      const owner = `grantee-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const other = `bystander-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const granteeUser = await seedUser(owner)
      const otherUser = await seedUser(other)
      await seedMember(workspace.id, granteeUser.id, 'member')
      await seedMember(workspace.id, otherUser.id, 'admin')

      await connect(browser, { email: owner, workspaceId: workspace.id })

      browser.clientIp = '203.0.113.243'
      /*
       * An admin, deliberately: a grant is a personal credential, so seniority in the
       * workspace does not confer visibility into it.
       */
      const settingsResponse = await settings(browser, workspace.slug, await accessJwt(browser, other))
      await expect(settingsResponse.json()).resolves.toStrictEqual([])
    })
  })

  describe('the scheduled purge', () => {
    test<OAuthTestContext>('clears dead OAuth records without touching a live grant', async ({ browser }) => {
      const workspace = await seedWorkspace()
      const email = `purge-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const user = await seedUser(email)
      await seedMember(workspace.id, user.id, 'member')
      const { tokens } = await connect(browser, { email, workspaceId: workspace.id })

      await purgeExpiredOAuthData(env)

      await expect(mcpCall(workspace.id, tokens.access_token, 'list_projects')).resolves.toHaveProperty('status', 200)
    })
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

    test<ConsentTestContext>('does not name a redirect origin on a page with no form to submit', async ({
      browser,
      consentFixture: { email },
    }) => {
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
    })

    test<ConsentTestContext>('refuses to process consent at all when JWT_SECRET is unset', async ({
      browser,
      consentFixture: { email, workspaceId },
    }) => {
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
    })
  })

  describe('workspace confinement survives a header that says otherwise', () => {
    test<OAuthTestContext>('403s an OAuth token aimed at its own workspace but labelled as another', async ({
      browser,
    }) => {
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
    })
  })

  describe('existing credentials are untouched by the provider', () => {
    test('a pk_ API token still reaches the MCP endpoint', async () => {
      /*
       * The regression this guards: declaring /mcp/ an apiRoute makes the provider
       * answer every request there itself, 401ing anything that is not one of its own
       * tokens. worker.ts only routes OAuth-shaped bearers into it for this reason.
       */
      const fixture = await seedFixture()
      const res = await mcpCall(fixture.workspace.id, fixture.token, 'list_projects')

      expect(res.status).toBe(200)
    })

    test<OAuthTestContext>("an unauthenticated MCP request still gets projektor's own 401 challenge", async ({
      browser,
    }) => {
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
    })
  })
})
