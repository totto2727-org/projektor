import { getOAuthApi } from '@cloudflare/workers-oauth-provider'
import type {
  ClientRegistrationCallbackOptions,
  OAuthHelpers,
  OAuthProviderOptions,
} from '@cloudflare/workers-oauth-provider'
// Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
import { Predicate } from 'effect'

import { hasSingleItem } from '#contracts/item-count.ts'

import { OAUTH_SCOPES_SUPPORTED } from './auth-scopes.ts'

export const TOKEN_ENDPOINT = '/oauth/token'
export const AUTHORIZE_ENDPOINT = '/oauth/authorize'
// Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
export const REGISTRATION_ENDPOINT = '/oauth/register'
export interface OAuthEnvironment {
  OAUTH_KV: KVNamespace
}

// Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
const validateNativeClient = function validateNativeClient({
  clientMetadata,
}: ClientRegistrationCallbackOptions): { description: string } | undefined {
  const redirects = clientMetadata.redirect_uris
  const redirect: unknown = Array.isArray(redirects) && hasSingleItem(redirects) ? redirects[0] : undefined
  if (clientMetadata.token_endpoint_auth_method === 'none' && Predicate.isString(redirect) && URL.canParse(redirect)) {
    const url = new URL(redirect)
    if (
      url.protocol === 'http:' &&
      (url.hostname === '127.0.0.1' || url.hostname === '[::1]') &&
      !url.username &&
      !url.password &&
      !redirect.includes('#')
    ) {
      return undefined
    }
  }
  return { description: 'Dynamic registration requires a public client with one HTTP loopback IP redirect URI.' }
}

/**
 * Define the routes and protocol options shared by the OAuth provider's entry points.
 *
 * @param {ExportedHandler<E>} app The Worker handler for API and fallback requests.
 * @returns {OAuthProviderOptions<E>} The endpoint, registration and scope settings for that handler.
 */
export const providerOptions = function providerOptions<E extends OAuthEnvironment>(
  app: ExportedHandler<E>,
): OAuthProviderOptions<E> {
  return {
    apiRoute: '/mcp/',
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Hono and the maintenance fetch handler both implement fetch, which Cloudflare's ExportedHandler declares optional and the OAuth SDK requires.
    apiHandler: app as OAuthProviderOptions<E>['apiHandler'],
    defaultHandler: app,
    authorizeEndpoint: AUTHORIZE_ENDPOINT,
    tokenEndpoint: TOKEN_ENDPOINT,
    // Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
    clientRegistrationEndpoint: REGISTRATION_ENDPOINT,
    clientRegistrationCallback: validateNativeClient,
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: [...OAUTH_SCOPES_SUPPORTED],
  }
}

const UNUSED_HANDLER: ExportedHandler<OAuthEnvironment> = { fetch: () => new Response('Not found', { status: 404 }) }

/**
 * Delegate the credential lifecycle to the OAuth provider and its dedicated KV namespace.
 *
 * @param {OAuthEnvironment} env The environment containing the credential namespace binding.
 * @returns {OAuthHelpers} The provider's operations for managing OAuth clients and grants.
 */
export const oauthApi = function oauthApi(env: OAuthEnvironment): OAuthHelpers {
  return getOAuthApi(providerOptions(UNUSED_HANDLER), env)
}
