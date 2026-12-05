import { String, Predicate } from 'effect'
import { assert, expect } from 'vite-plus/test'

import { HTTP_OK, HTTP_FOUND } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { SECONDS_PER_HOUR, currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { b64urlEncode, generateAccessSigningKeys, signTestJwt } from './access-signing-fixture.ts'
import { env, resetCoreAuthCaches } from './fixture-api.ts'
import { seedMember, seedUser, seedWorkspace } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody, stringifyOrderedFields } from './native-fetch.ts'

const UUID_PREFIX_LENGTH = 8
const PKCE_VERIFIER_BYTES = 32
const MCP_REQUEST_ID = 1
const EXCHANGE_HOST_COUNT = 250
const FIRST_EXCHANGE_HOST = 1
const BROWSER_HOST_COUNT = 200
const FIRST_BROWSER_HOST = 10

export const HOST = 'https://projektor.example.com'
export const CLIENT_REDIRECT = 'https://claude.ai/api/mcp/auth_callback'
// Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
export const ORCA_REDIRECT = 'http://127.0.0.1:40927/callback'

/*
 * The rate limiter is IP-keyed for requests with no bearer token, and
 * vite.config.ts sets RATE_LIMIT_AUTH_MAX=3. A whole authorization flow is more
 * than three such requests, so each test gets its own bucket.
 */
export interface OAuthBrowser {
  clientIp: string
  signingKey: CryptoKey
}
export const browserHeaders = function browserHeaders(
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

const installAccessKeys = async function installAccessKeys(): Promise<CryptoKey> {
  const pair = await generateAccessSigningKeys()
  await resetCoreAuthCaches()
  env.CF_ACCESS_TEAM_DOMAIN = CF_DOMAIN
  env.CF_ACCESS_AUDIENCE = CF_AUDIENCE
  await env.KV.put('cf-access-certs', JSON.stringify([pair.publicJwk]))
  return pair.privateKey
}

export const accessJwt = async function accessJwt(browser: OAuthBrowser, email: string): Promise<string> {
  return signTestJwt(browser.signingKey, [
    ['exp', currentEpochSeconds() + SECONDS_PER_HOUR],
    ['aud', CF_AUDIENCE],
    ['iss', `https://${CF_DOMAIN}`],
    ['email', email],
  ])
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

export const seedOAuthClientId = async function seedOAuthClientId(
  redirectUris: string[] = [CLIENT_REDIRECT],
): Promise<string> {
  /*
   * Opaque, i.e. a DCR-registered client. A CIMD client's id is an HTTPS URL the
   * provider fetches over the network, which is not seedable from a test.
   */
  const clientId = `test-client-${String.takeLeft(await runTestEffect(fixtureUuid), UUID_PREFIX_LENGTH)}`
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

export const pkce = async function pkce(): Promise<{ verifier: string; challenge: string }> {
  // oxlint-disable-next-line rules/no-raw-crypto -- The OAuth client generates a fresh 32-byte PKCE verifier for each authorization flow.
  const verifier = b64urlEncode(crypto.getRandomValues(new Uint8Array(PKCE_VERIFIER_BYTES)))
  // oxlint-disable-next-line rules/no-raw-crypto -- Derive the S256 challenge with the browser API independently of the provider under test.
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return { verifier, challenge: b64urlEncode(new Uint8Array(digest)) }
}

export const authorizeUrl = function authorizeUrl(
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
export const consentTokenFrom = function consentTokenFrom(html: string): string {
  const match = /name="consent_token" value="(?<token>[^"]+)"/u.exec(html)
  assert.isNotNull(match, 'consent screen did not render a consent_token')
  return match[1]
}

export const redirectLocation = function redirectLocation(response: Response): URL {
  const location = response.headers.get('Location')
  assert.isNotNull(location)
  return new URL(location)
}

export const postConsent = async function postConsent(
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
export const exchange = async function exchange(body: Record<string, string>, ip?: string): Promise<Response> {
  const requestUrl = `${HOST}/oauth/token`
  const requestOptions = requestOptionsWithBody(
    'POST',
    {
      'CF-Connecting-IP': ip ?? `198.51.100.${Math.floor(Math.random() * EXCHANGE_HOST_COUNT) + FIRST_EXCHANGE_HOST}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    new URLSearchParams(body).toString(),
  )
  return fetchNativeApi(requestUrl, requestOptions)
}

// Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
export const registerClient = async function registerClient(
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

export interface TokenResponse {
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
export const connect = async function connect(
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
  expect(consentPage.status).toBe(HTTP_OK)

  const approved = await postConsent(
    browser,
    { consent_token: consentTokenFrom(await consentPage.text()), decision: 'approve' },
    jwt,
  )
  expect(approved.status).toBe(HTTP_FOUND)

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
  expect(res.status).toBe(HTTP_OK)
  return { tokens: await res.json<TokenResponse>(), clientId, resource }
}

export const mcpCall = async function mcpCall(
  workspaceId: string,
  token: string,
  tool: { name: string; arguments?: unknown },
): Promise<Response> {
  return fetchNativeApi(
    `${HOST}/mcp/${workspaceId}`,
    requestOptionsWithBody(
      'POST',
      { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      stringifyOrderedFields([
        ['jsonrpc', '2.0'],
        ['id', MCP_REQUEST_ID],
        ['method', 'tools/call'],
        ['params', { name: tool.name, arguments: tool.arguments ?? {} }],
      ]),
    ),
  )
}

export const seedWorkspaceOwner = async function seedWorkspaceOwner(prefix: string): Promise<{
  workspace: Awaited<ReturnType<typeof seedWorkspace>>
  user: Awaited<ReturnType<typeof seedUser>>
  email: string
}> {
  const workspace = await seedWorkspace()
  const email = `${prefix}-${String.takeLeft(await runTestEffect(fixtureUuid), UUID_PREFIX_LENGTH)}@example.com`
  const user = await seedUser(email)
  await seedMember(workspace.id, user.id, 'owner')
  return { workspace, user, email }
}

interface ConsentFixture {
  email: string
  workspaceId: string
}

export interface OAuthTestContext {
  browser: OAuthBrowser
}
export interface ConsentTestContext extends OAuthTestContext {
  consentFixture: ConsentFixture
}

export const fetchConsentPage = async function fetchConsentPage(
  browser: OAuthBrowser,
  { email, workspaceId }: ConsentFixture,
): Promise<Response> {
  const clientId = await seedOAuthClientId()
  const { challenge } = await pkce()
  return fetchNativeApi(authorizeUrl({ clientId, challenge, resource: `${HOST}/mcp/${workspaceId}` }), {
    headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': await accessJwt(browser, email) }),
  })
}

export const createOAuthBrowser = async function createOAuthBrowser(): Promise<OAuthBrowser> {
  const clientIp = `203.0.113.${Math.floor(Math.random() * BROWSER_HOST_COUNT) + FIRST_BROWSER_HOST}`
  const signingKey = await installAccessKeys()
  return { clientIp, signingKey }
}
