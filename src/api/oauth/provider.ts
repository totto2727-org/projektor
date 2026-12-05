import { OAuthProvider } from '@cloudflare/workers-oauth-provider'
import { Effect, Option, Result } from 'effect'

import { readBearerToken } from '#api/auth/bearer.ts'
import { bumpRateCounterEffect } from '#api/middleware/rate-limit.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
// Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
import {
  AUTHORIZE_ENDPOINT,
  providerOptions,
  REGISTRATION_ENDPOINT,
  TOKEN_ENDPOINT,
} from '#contracts/oauth-provider.ts'
import type { OAuthFetchHandler } from '#contracts/oauth-provider.ts'
import { parseRateLimitSetting } from '#contracts/request-rate-limit.ts'
import type { ApiEnv } from '#types'

// Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
export { AUTHORIZE_ENDPOINT, oauthApi, REGISTRATION_ENDPOINT, TOKEN_ENDPOINT } from '#contracts/oauth-provider.ts'

/*
 * PROJ-656/657: the OAuth 2.1 token lifecycle, delegated to Cloudflare's provider.
 *
 * Why the library at all: it brings PKCE, single-use authorization codes, rotating
 * refresh tokens, RFC 7009 revocation, RFC 8707 resource indicators, CIMD client
 * registration, and RFC 8252 §7.3 loopback redirect matching — the last of which is
 * what makes Claude Code's ephemeral-port callback work. That is the half of OAuth
 * that is dangerous to hand-roll. See PROJ-654 for the evidence behind adopting it.
 *
 * Pinned exactly. The package is pre-1.0 and its surface has moved recently (CIMD,
 * resolveExternalToken and ExternalTokenError are all recent additions), so a float
 * on the minor is a float on our token security.
 */

const OAUTH_ACCESS_TOKEN_PART_COUNT = 3

/*
 * The library's own access tokens are `<userId>:<grantId>:<secret>`. worker.ts routes a
 * request to the provider only when the bearer has that shape, so every other
 * credential projektor accepts — `pk_` API tokens, the Cloudflare Access cookie, the
 * dev bypass, the PUBLIC_READ_ONLY viewer — never enters the provider and keeps
 * working exactly as before. Without that check, declaring /mcp/ an `apiRoute` would
 * 401 every request that arrives without a bearer, silently breaking anonymous
 * read-only instances (the live demo) and local dev.
 */
export const isOAuthAccessToken = function isOAuthAccessToken(request: Request): boolean {
  const token = readBearerToken(request.headers.get('Authorization'))
  return token?.split(':').length === OAUTH_ACCESS_TOKEN_PART_COUNT
}

/*
 * TODO: Orca lacks CIMD, so DCR is temporary. Restore the pre-fix code once Orca supports CIMD.
 * The provider serves registration and token requests and injects its helpers
 * before passing authorization requests to Projektor's consent route.
 */
export const isOAuthProviderPath = function isOAuthProviderPath(pathname: string): boolean {
  // Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
  return pathname === TOKEN_ENDPOINT || pathname === AUTHORIZE_ENDPOINT || pathname === REGISTRATION_ENDPOINT
}

/*
 * Revocation shares this URL: the provider handles issuance, refresh and RFC 7009
 * revocation on the one token endpoint, which is why the discovery document
 * advertises `revocation_endpoint` as the same path rather than a separate /oauth/revoke.
 */
export const createOAuthProvider = function createOAuthProvider(app: OAuthFetchHandler<ApiEnv>): OAuthProvider<ApiEnv> {
  return new OAuthProvider<ApiEnv>(providerOptions(app))
}

// Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
/**
 * These endpoints enter the OAuth provider before the Effect HTTP router.
 *
 * @param {Request} request The OAuth request received by the Worker.
 * @param {ApiEnv} env The API bindings and settings for the request counter.
 * @returns {Effect.Effect<Option.Option<Response>>} The rate-limit or counter-unavailable response, or none when processing can continue.
 */
export const oauthProviderRateLimited = Effect.fn('projektor.api.oauth.rateLimit')(function* (
  request: Request,
  env: ApiEnv,
) {
  const { pathname } = new URL(request.url)
  const isRegistration = pathname === REGISTRATION_ENDPOINT && request.method === 'POST'
  if (pathname !== TOKEN_ENDPOINT && !isRegistration) {
    return Option.none()
  }

  const ip = request.headers.get('CF-Connecting-IP') ?? '127.0.0.1'
  const windowSecs = parseRateLimitSetting(env.RATE_LIMIT_WINDOW_SECS ?? '60')
  const limit = parseRateLimitSetting(env.RATE_LIMIT_AUTH_MAX ?? '300')
  // Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
  const endpoint = isRegistration ? 'oauth-registration' : 'oauth-token'

  const count = yield* Effect.result(bumpRateCounterEffect(env, `${endpoint}:${ip}`, windowSecs))
  if (Result.isFailure(count)) {
    // Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
    hostDiagnostics.error('OAuth rate-limit counter unavailable', { endpoint, err: String(count.failure) })
    // A registration creates a new KV record for an anonymous caller.
    if (isRegistration) {
      return Option.some(Response.json({ error: 'temporarily_unavailable' }, { status: 503 }))
    }
    return Option.none()
  }
  if (count.success <= limit) {
    return Option.none()
  }

  return Option.some(
    Response.json(
      // Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
      {
        error: 'slow_down',
        error_description: isRegistration ? 'Too many registration requests' : 'Too many token requests',
      },
      { headers: { 'Retry-After': String(windowSecs) }, status: 429 },
    ),
  )
})
