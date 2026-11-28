import { String, Predicate, Effect, Schema, Result } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { z } from 'zod'

import { createLocalCache } from '#commands/cache.ts'
import { ensureUserProvisioned } from '#commands/provisioning.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { HTTP_SERVICE_UNAVAILABLE, HTTP_UNAUTHORIZED } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import {
  MILLISECONDS_PER_SECOND,
  SECONDS_PER_HOUR,
  SECONDS_PER_MINUTE,
  currentEpochMilliseconds,
  currentEpochSeconds,
} from '#contracts/time.ts'
import type { AuthInfo, Env } from '#types'

const JWT_SEGMENT_COUNT = 3
const MIN_JWT_EMAIL_LENGTH = 1
const BASE64_QUANTUM_WIDTH = 4
const BASE64_PADDING_START = 0
const DECODED_BYTE_INDEX = 0

/** Only browser verification/provisioning capabilities, never OAuth signing secrets. */
export type BrowserAuthEnvironment = Pick<
  Env,
  | 'DB'
  | 'KV'
  | 'CF_ACCESS_TEAM_DOMAIN'
  | 'CF_ACCESS_AUDIENCE'
  | 'ENVIRONMENT'
  | 'DEV_USER_EMAIL'
  | 'ADMIN_EMAILS'
  | 'DEFAULT_WORKSPACE_SLUG'
  | 'DEFAULT_WORKSPACE_NAME'
  | 'AUTO_JOIN_ROLE'
  | 'WORKSPACE_DOMAIN_MAP'
>
export interface AuthUser {
  id: string
  email: string
  name: string
}
export interface BrowserPrincipal {
  user: AuthUser
  auth: AuthInfo
}
// oxlint-disable-next-line rules/require-tagged-error -- Core classifies this constructor by instanceof and reads its status; native Error keeps message non-enumerable alongside the existing own name and tag.
export class BrowserAuthenticationError extends Error {
  // oxlint-disable-next-line rules/no-readonly -- Core maps this original, enumerable status to 401 or 503; consumers must not reassign the classification.
  public readonly status: typeof HTTP_UNAUTHORIZED | typeof HTTP_SERVICE_UNAVAILABLE
  // oxlint-disable-next-line rules/require-tagged-data -- Keep the enumerable authentication tag and name while Error.message stays non-enumerable during serialization.
  public _tag = 'BrowserAuthenticationError' as const
  public constructor(status: typeof HTTP_UNAUTHORIZED | typeof HTTP_SERVICE_UNAVAILABLE, message: string) {
    super(message)
    this.status = status
    this.name = 'BrowserAuthenticationError'
  }
}

const JwtHeaderSchema = z.object({ alg: z.string(), kid: z.string().optional() })

const JwtAudienceSchema = z.union([z.string(), z.array(z.string())])

const JwtPayloadSchema = z.object({
  exp: z.number(),
  iat: z.number().optional(),
  aud: JwtAudienceSchema,
  iss: z.string(),
  email: z.string().min(MIN_JWT_EMAIL_LENGTH),
})

const base64urlDecode = function base64urlDecode(value: string): string {
  const standardBase64 = value.replaceAll('-', '+').replaceAll('_', '/')
  const paddingLength = (BASE64_QUANTUM_WIDTH - (value.length % BASE64_QUANTUM_WIDTH)) % BASE64_QUANTUM_WIDTH
  const padded = standardBase64 + '=='.slice(BASE64_PADDING_START, paddingLength)
  return atob(padded)
}

interface JwtFields {
  header: JwtHeader
  payload: JwtPayload
}

const decodeJwtFields = function decodeJwtFields(parts: Readonly<string[]>): JwtFields | undefined {
  if (parts.length !== JWT_SEGMENT_COUNT) {
    return undefined
  }
  try {
    const header = JwtHeaderSchema.parse(JSON.parse(base64urlDecode(parts[0])))
    const payload = JwtPayloadSchema.parse(JSON.parse(base64urlDecode(parts[1])))
    return { header, payload }
  } catch {
    return undefined
  }
}
const jwtClaimsValid = function jwtClaimsValid(
  { header, payload }: JwtFields,
  audience: string,
  issuer: string,
): boolean {
  if (header.alg !== 'RS256' || payload.exp < currentEpochSeconds()) {
    return false
  }
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
  return audiences.includes(audience) && payload.iss === issuer
}
const validJwtPayload = function validJwtPayload(
  parts: Readonly<string[]>,
  audience: string,
  issuer: string,
): JwtPayload | undefined {
  const decoded = decodeJwtFields(parts)
  return decoded && jwtClaimsValid(decoded, audience, issuer) ? decoded.payload : undefined
}
/**
 * Injectable keys preserve the API's native regression verifier contract.
 *
 * @param {string} jwt Compact JWT received from Access.
 * @param {JsonWebKey[]} keys Candidate public signing keys.
 * @param {string} audience Expected Access application audience.
 * @param {string} issuer Expected Access team issuer URL.
 * @returns {Promise<{ email: string } | null>} The verified email, or null if claims or signature verification fail.
 */
// oxlint-disable-next-line eslint/max-params -- The injected-key verifier takes the JWT, rotating key set, expected audience and expected issuer as positional arguments at its existing callers.
export const verifyJwtPayload = async function verifyJwtPayload(
  jwt: string,
  keys: JsonWebKey[],
  audience: string,
  issuer: string,
): Promise<{ email: string } | null> {
  const parts = jwt.split('.')
  const payload = validJwtPayload(parts, audience, issuer)
  if (!payload) {
    // oxlint-disable-next-line unicorn/no-null -- The exported JWT verifier reports an invalid credential as null.
    return null
  }
  const signature = Result.try(() =>
    Uint8Array.from(base64urlDecode(parts[2]), (character) => character.codePointAt(DECODED_BYTE_INDEX) ?? Number.NaN),
  )
  if (Result.isFailure(signature)) {
    // oxlint-disable-next-line unicorn/no-null -- The exported JWT verifier reports an invalid credential as null.
    return null
  }
  const input = new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  const candidates = keys.values()
  const verifyNextKey = async (): Promise<boolean> => {
    const next = candidates.next()
    if (next.done === true) {
      return false
    }
    const jwk = next.value
    try {
      // oxlint-disable-next-line rules/no-raw-crypto -- Import each Access issuer JWK for RS256; a key rejected by Workers must fall through to the next candidate.
      const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, [
        'verify',
      ])
      // oxlint-disable-next-line rules/no-raw-crypto -- Verify the original compact JWT signing input using the candidate RSA public key.
      if (await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature.success, input)) {
        return true
      }
    } catch {
      // A key can be unusable during rotation. Try the remaining public keys.
    }
    return verifyNextKey()
  }
  // oxlint-disable-next-line unicorn/no-null -- The exported JWT verifier reports an invalid credential as null.
  return (await verifyNextKey()) ? { email: payload.email } : null
}
type JwtHeader = z.infer<typeof JwtHeaderSchema>
type JwtPayload = z.infer<typeof JwtPayloadSchema>
// Access JWKS is public, independent of the API Worker transport or JWT_SECRET.
const JwkSchema = Schema.Struct({
  kty: Schema.String,
  kid: Schema.optional(Schema.String),
  alg: Schema.optional(Schema.String),
  use: Schema.optional(Schema.String),
  n: Schema.optional(Schema.String),
  e: Schema.optional(Schema.String),
  ext: Schema.optional(Schema.Boolean),
  key_ops: Schema.optional(Schema.Array(Schema.String)),
})
const JwksSchema = Schema.Struct({ keys: Schema.Array(JwkSchema) })
const decodeJwksResponse = HttpClientResponse.schemaBodyJson(JwksSchema)
const CERTS_CACHE_KEY = 'cf-access-certs'
const CERTS_LOCAL_TTL_MS = SECONDS_PER_HOUR * MILLISECONDS_PER_SECOND
const certsCache = {
  keys: createLocalCache<JsonWebKey[]>(CERTS_LOCAL_TTL_MS),
  lastForcedRefreshAt: 0,
}

const FORCE_REFRESH_COOLDOWN_MS = SECONDS_PER_MINUTE * MILLISECONDS_PER_SECOND
const readCachedAuthValue = async function readCachedAuthValue<T>(
  read: () => Promise<T>,
  failureMessage: string,
): Promise<T | undefined> {
  try {
    return await read()
  } catch (error) {
    hostDiagnostics.error(failureMessage, error)
    return undefined
  }
}

const fetchAndCacheCfAccessKeys = async function fetchAndCacheCfAccessKeys(
  env: BrowserAuthEnvironment,
): Promise<JsonWebKey[]> {
  const request = HttpClientRequest.get(`https://${env.CF_ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`)
  // oxlint-disable-next-line rules/no-effect-runtime-run -- The Promise-based Access cache awaits the scoped Effect HTTP response before writing either cache.
  const body = await Effect.runPromise(
    HttpClient.execute(request).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(decodeJwksResponse),
      Effect.scoped,
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
    ),
  )
  const keys: JsonWebKey[] = body.keys.map(({ key_ops, ...key }) =>
    key_ops ? Object.assign(key, { key_ops: [...key_ops] }) : key,
  )
  try {
    await env.KV.put(CERTS_CACHE_KEY, JSON.stringify(keys), { expirationTtl: 3600 })
  } catch (error) {
    hostDiagnostics.error('[auth] failed to cache cf-access-certs in KV, continuing without it:', error)
  }
  certsCache.keys.set(CERTS_CACHE_KEY, keys)
  return keys
}
const getCfAccessKeys = async function getCfAccessKeys(
  env: BrowserAuthEnvironment,
  opts?: { forceRefresh?: boolean },
): Promise<JsonWebKey[]> {
  if (
    opts?.forceRefresh === true &&
    currentEpochMilliseconds() - certsCache.lastForcedRefreshAt >= FORCE_REFRESH_COOLDOWN_MS
  ) {
    certsCache.lastForcedRefreshAt = currentEpochMilliseconds()
    return fetchAndCacheCfAccessKeys(env)
  }
  const localKeys = certsCache.keys.get(CERTS_CACHE_KEY)
  if (localKeys) {
    return localKeys
  }
  const keys = await readCachedAuthValue(
    async () => env.KV.get<JsonWebKey[]>(CERTS_CACHE_KEY, 'json'),
    '[auth] failed to read cf-access-certs from KV, fetching fresh:',
  )
  if (keys) {
    certsCache.keys.set(CERTS_CACHE_KEY, keys)
    return keys
  }
  return fetchAndCacheCfAccessKeys(env)
}
const getCfAccessKeysOrUnavailable = async function getCfAccessKeysOrUnavailable(
  env: BrowserAuthEnvironment,
  opts?: { forceRefresh?: boolean },
): Promise<JsonWebKey[]> {
  try {
    return await getCfAccessKeys(env, opts)
  } catch {
    throw new BrowserAuthenticationError(HTTP_SERVICE_UNAVAILABLE, 'Authentication temporarily unavailable')
  }
}
const inMemoryUserCache = new Map<string, { user: AuthUser; expiresAt: number }>()
const USER_LOCAL_TTL_MS = 300_000
/**
 * Shared by Access/dev and the API-only opt-in public identity strategy.
 *
 * @param {string} email Email from the authenticated identity strategy.
 * @param {D1Database} db Database that stores user records.
 * @param {KVNamespace} [kv] Optional cache shared across Worker instances.
 * @returns {Promise<AuthUser>} The user record associated with the email.
 */
export const upsertUserByEmail = async function upsertUserByEmail(
  email: string,
  db: D1Database,
  kv?: KVNamespace,
): Promise<AuthUser> {
  const local = inMemoryUserCache.get(email)
  if (local && local.expiresAt > currentEpochMilliseconds()) {
    return local.user
  }
  if (kv) {
    const user = await readCachedAuthValue(
      async () => kv.get<AuthUser>(`user-by-email:${email}`, 'json'),
      `[auth] failed to read user-by-email:${email} from KV, continuing:`,
    )
    if (user) {
      inMemoryUserCache.set(email, { user, expiresAt: currentEpochMilliseconds() + USER_LOCAL_TTL_MS })
      return user
    }
  }
  await db
    .prepare(`INSERT INTO users (id,email,name,created_at) VALUES (?,?,?,?)
    ON CONFLICT(email) DO UPDATE SET name = excluded.name`)
    // oxlint-disable-next-line rules/no-raw-crypto -- Generate the D1 user UUID synchronously after preparing the insert and before issuing the write.
    .bind(crypto.randomUUID(), email, email.split('@')[0], currentEpochSeconds())
    .run()
  const user = await db.prepare('SELECT id, email, name FROM users WHERE email = ?').bind(email).first<AuthUser>()
  if (!user) {
    // oxlint-disable-next-line rules/require-tagged-error -- Core rethrows this unexpected D1 failure to infrastructure logging; keep the native Error name, message and absence of public authentication fields.
    throw new Error('Failed to upsert user')
  }
  if (kv) {
    try {
      await kv.put(`user-by-email:${email}`, JSON.stringify(user), { expirationTtl: 300 })
    } catch (error) {
      hostDiagnostics.error(`[auth] failed to cache user-by-email:${email} in KV, continuing without it:`, error)
    }
  }
  inMemoryUserCache.set(email, { user, expiresAt: currentEpochMilliseconds() + USER_LOCAL_TTL_MS })
  return user
}
export const authenticateAccessJwt = async function authenticateAccessJwt(
  jwt: string,
  env: BrowserAuthEnvironment,
): Promise<BrowserPrincipal> {
  const parts = jwt.split('.')
  const issuer = `https://${env.CF_ACCESS_TEAM_DOMAIN}`
  if (!validJwtPayload(parts, env.CF_ACCESS_AUDIENCE, issuer)) {
    throw new BrowserAuthenticationError(HTTP_UNAUTHORIZED, 'Invalid Access token')
  }
  const keys = await getCfAccessKeysOrUnavailable(env)
  const verified = await verifyJwtPayload(jwt, keys, env.CF_ACCESS_AUDIENCE, issuer)
  // Retry verification only if the rate-limited refresh supplies different signing keys.
  const freshKeys = verified ? undefined : await getCfAccessKeysOrUnavailable(env, { forceRefresh: true })
  const result =
    freshKeys && freshKeys !== keys ? await verifyJwtPayload(jwt, freshKeys, env.CF_ACCESS_AUDIENCE, issuer) : verified
  if (!result) {
    throw new BrowserAuthenticationError(HTTP_UNAUTHORIZED, 'Invalid Access token')
  }
  const user = await upsertUserByEmail(result.email, env.DB, env.KV)
  await ensureUserProvisioned(env, user)
  return { user, auth: { kind: 'human', method: 'access' } }
}
export const authenticateDevelopment = async function authenticateDevelopment(
  env: BrowserAuthEnvironment,
): Promise<BrowserPrincipal | undefined> {
  if (env.ENVIRONMENT !== 'development' || !isNonEmptyText(env.DEV_USER_EMAIL)) {
    return undefined
  }
  const user = await upsertUserByEmail(env.DEV_USER_EMAIL, env.DB)
  await ensureUserProvisioned(env, user)
  return { user, auth: { kind: 'human', method: 'dev' } }
}
export const parseCookie = function parseCookie(cookieHeader: string, name: string): string | undefined {
  const match = cookieHeader
    .split(';')
    .values()
    .map((part) => part.trim().split('='))
    .find(([key]) => key.trim() === name)
  if (!match) {
    return undefined
  }
  const [, ...value] = match
  return value.join('=').trim()
}
/**
 * A present but invalid Access credential never falls back to a development identity.
 *
 * @param {Request} request Request carrying the Access header or authorization cookie.
 * @param {BrowserAuthEnvironment} env Browser authentication configuration and provisioning bindings.
 * @returns {Promise<BrowserPrincipal>} The verified Access principal or the configured development principal.
 */
export const authenticateBrowser = async function authenticateBrowser(
  request: Request,
  env: BrowserAuthEnvironment,
): Promise<BrowserPrincipal> {
  const jwt =
    request.headers.get('Cf-Access-Jwt-Assertion') ??
    parseCookie(request.headers.get('cookie') ?? '', 'CF_Authorization')
  if (Predicate.isNotNullish(jwt) && String.isNonEmpty(jwt)) {
    return authenticateAccessJwt(jwt, env)
  }
  const principal = await authenticateDevelopment(env)
  if (principal) {
    return principal
  }
  throw new BrowserAuthenticationError(HTTP_UNAUTHORIZED, 'Unauthorized')
}
export const resetAuthCachesForTests = function resetAuthCachesForTests(): void {
  certsCache.keys.invalidate(CERTS_CACHE_KEY)
  inMemoryUserCache.clear()
}
