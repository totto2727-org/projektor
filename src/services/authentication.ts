import { Cause, Data, String, Predicate, Effect, Function, Option, Schema, Result } from 'effect'
import { SecureRandom, Signature } from 'effect/crypto'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { Jwk } from 'effect/jose'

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
export class BrowserAuthenticationError extends Data.TaggedError('BrowserAuthenticationError')<{
  status: typeof HTTP_UNAUTHORIZED | typeof HTTP_SERVICE_UNAVAILABLE
  message: string
}> {
  public constructor(status: typeof HTTP_UNAUTHORIZED | typeof HTTP_SERVICE_UNAVAILABLE, message: string) {
    super({ status, message })
  }
}

const JwtHeaderSchema = Schema.Struct({ alg: Schema.String, kid: Schema.optionalKey(Schema.String) })

const JwtAudienceSchema = Schema.Union([Schema.String, Schema.Array(Schema.String)])

const JwtPayloadSchema = Schema.Struct({
  exp: Schema.Finite,
  iat: Schema.optionalKey(Schema.Finite),
  aud: JwtAudienceSchema,
  iss: Schema.String,
  email: Schema.String.check(Schema.isMinLength(MIN_JWT_EMAIL_LENGTH)),
})

const decodeJwtHeader = Schema.decodeResult(Schema.fromJsonString(JwtHeaderSchema))
const decodeJwtPayload = Schema.decodeResult(Schema.fromJsonString(JwtPayloadSchema))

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

const decodeJwtFields = function decodeJwtFields(parts: string[]): JwtFields | undefined {
  if (parts.length !== JWT_SEGMENT_COUNT) {
    return undefined
  }
  try {
    const header = decodeJwtHeader(base64urlDecode(parts[0]))
    const payload = decodeJwtPayload(base64urlDecode(parts[1]))
    if (Result.isFailure(header) || Result.isFailure(payload)) {
      return undefined
    }
    return { header: header.success, payload: payload.success }
  } catch {
    return undefined
  }
}
const jwtClaimsValid = function jwtClaimsValid(
  { header, payload }: JwtFields,
  { audience, issuer }: AccessClaims,
): boolean {
  if (header.alg !== 'RS256' || payload.exp < currentEpochSeconds()) {
    return false
  }
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
  return audiences.includes(audience) && payload.iss === issuer
}
interface AccessClaims {
  audience: string
  issuer: string
}
const validJwtPayload = function validJwtPayload(parts: string[], claims: AccessClaims): JwtPayload | undefined {
  const decoded = decodeJwtFields(parts)
  return decoded && jwtClaimsValid(decoded, claims) ? decoded.payload : undefined
}
const isPublicJwk = Schema.is(Jwk.PublicJwk)

export const verifyJwtPayload = Effect.fn('verifyJwtPayload')(function* (
  jwt: string,
  keys: JsonWebKey[],
  claims: AccessClaims,
): Effect.fn.Return<{ email: string } | undefined, never, Signature.Signature> {
  const parts = jwt.split('.')
  const payload = validJwtPayload(parts, claims)
  if (!payload) {
    return undefined
  }
  const signature = Result.try(() =>
    Uint8Array.from(base64urlDecode(parts[2]), (character) => character.codePointAt(DECODED_BYTE_INDEX) ?? Number.NaN),
  )
  if (Result.isFailure(signature)) {
    return undefined
  }
  const input = new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  const verifier = yield* Signature.Signature
  const matchingKey = yield* Effect.findFirst(keys, (jwk) =>
    isPublicJwk(jwk) && jwk.kty === 'RSA' && (!jwk.key_ops || new Set(jwk.key_ops).size === jwk.key_ops.length)
      ? Jwk.importPublic(jwk, 'RS256').pipe(
          Effect.flatMap(({ key }) => verifier.verify(key, signature.success, input)),
          Effect.orElseSucceed(() => false),
        )
      : Effect.succeed(false),
  )
  return Option.isSome(matchingKey) ? { email: payload.email } : undefined
})
type JwtHeader = typeof JwtHeaderSchema.Type
type JwtPayload = typeof JwtPayloadSchema.Type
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
const readCachedAuthValue = <T>(read: () => Promise<T>, failureMessage: string): Effect.Effect<T | undefined> =>
  Effect.tryPromise({ try: read, catch: Function.identity }).pipe(
    Effect.match({
      onSuccess: Function.identity,
      onFailure: (error): T | undefined => {
        hostDiagnostics.error(failureMessage, error)
        return undefined
      },
    }),
  )

const fetchAndCacheCfAccessKeys = Effect.fn('fetchAndCacheCfAccessKeys')(function* (
  env: BrowserAuthEnvironment,
): Effect.fn.Return<JsonWebKey[], BrowserAuthenticationError, HttpClient.HttpClient> {
  const request = HttpClientRequest.get(`https://${env.CF_ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`)
  const body = yield* HttpClient.execute(request).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(decodeJwksResponse),
    Effect.scoped,
    Effect.mapError(
      () => new BrowserAuthenticationError(HTTP_SERVICE_UNAVAILABLE, 'Authentication temporarily unavailable'),
    ),
  )
  const keys: JsonWebKey[] = body.keys.map(({ key_ops, ...key }) =>
    key_ops ? Object.assign(key, { key_ops: [...key_ops] }) : key,
  )
  yield* Effect.tryPromise({
    try: async () => env.KV.put(CERTS_CACHE_KEY, JSON.stringify(keys), { expirationTtl: 3600 }),
    catch: Function.identity,
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        hostDiagnostics.error('[auth] failed to cache cf-access-certs in KV, continuing without it:', error)
      }),
    ),
    Effect.tap(() =>
      Effect.sync(() => {
        certsCache.keys.set(CERTS_CACHE_KEY, keys)
      }),
    ),
    Effect.uninterruptible,
  )
  return keys
})
const getCfAccessKeys = Effect.fn('getCfAccessKeys')(function* (
  env: BrowserAuthEnvironment,
  opts?: { forceRefresh?: boolean },
): Effect.fn.Return<JsonWebKey[], BrowserAuthenticationError, HttpClient.HttpClient> {
  if (
    opts?.forceRefresh === true &&
    currentEpochMilliseconds() - certsCache.lastForcedRefreshAt >= FORCE_REFRESH_COOLDOWN_MS
  ) {
    certsCache.lastForcedRefreshAt = currentEpochMilliseconds()
    return yield* fetchAndCacheCfAccessKeys(env)
  }
  const localKeys = certsCache.keys.get(CERTS_CACHE_KEY)
  if (localKeys) {
    return localKeys
  }
  const keys = yield* readCachedAuthValue(
    async () => env.KV.get<JsonWebKey[]>(CERTS_CACHE_KEY, 'json'),
    '[auth] failed to read cf-access-certs from KV, fetching fresh:',
  )
  if (keys) {
    certsCache.keys.set(CERTS_CACHE_KEY, keys)
    return keys
  }
  return yield* fetchAndCacheCfAccessKeys(env)
})
const inMemoryUserCache = new Map<string, { user: AuthUser; expiresAt: number }>()
const USER_LOCAL_TTL_MS = 300_000
/**
 * Shared by Access/dev and the API-only opt-in public identity strategy.
 *
 * @param {string} email Email from the authenticated identity strategy.
 * @param {D1Database} db Database that stores user records.
 * @param {KVNamespace} [kv] Optional cache shared across Worker instances.
 * @returns {Effect.Effect<AuthUser, unknown, SecureRandom.SecureRandom>} The user record associated with the email.
 */
export const upsertUserByEmail = Effect.fn('upsertUserByEmail')(function* (
  email: string,
  db: D1Database,
  kv?: KVNamespace,
): Effect.fn.Return<AuthUser, unknown, SecureRandom.SecureRandom> {
  const local = inMemoryUserCache.get(email)
  if (local && local.expiresAt > currentEpochMilliseconds()) {
    return local.user
  }
  if (kv) {
    const user = yield* readCachedAuthValue(
      async () => kv.get<AuthUser>(`user-by-email:${email}`, 'json'),
      `[auth] failed to read user-by-email:${email} from KV, continuing:`,
    )
    if (user) {
      inMemoryUserCache.set(email, { user, expiresAt: currentEpochMilliseconds() + USER_LOCAL_TTL_MS })
      return user
    }
  }
  const userId = yield* SecureRandom.SecureRandom.use((service) => service.uuidV4())
  yield* Effect.tryPromise({
    try: async () =>
      db
        .prepare(`INSERT INTO users (id,email,name,created_at) VALUES (?,?,?,?)
    ON CONFLICT(email) DO UPDATE SET name = excluded.name`)
        .bind(userId, email, email.split('@')[0], currentEpochSeconds())
        .run(),
    catch: Function.identity,
  })
  const user = yield* Effect.tryPromise({
    try: async () => db.prepare('SELECT id, email, name FROM users WHERE email = ?').bind(email).first<AuthUser>(),
    catch: Function.identity,
  })
  if (!user) {
    return yield* Effect.fail(new Cause.NoSuchElementError('Failed to upsert user'))
  }
  if (kv) {
    yield* Effect.tryPromise({
      try: async () => kv.put(`user-by-email:${email}`, JSON.stringify(user), { expirationTtl: 300 }),
      catch: Function.identity,
    }).pipe(
      Effect.match({
        onSuccess: Function.constVoid,
        onFailure: (error) => {
          hostDiagnostics.error(`[auth] failed to cache user-by-email:${email} in KV, continuing without it:`, error)
        },
      }),
    )
  }
  inMemoryUserCache.set(email, { user, expiresAt: currentEpochMilliseconds() + USER_LOCAL_TTL_MS })
  return user
})
export type BrowserAuthServices = HttpClient.HttpClient | Signature.Signature | SecureRandom.SecureRandom

const provisionBrowserPrincipal = Effect.fn('provisionBrowserPrincipal')(function* (
  env: BrowserAuthEnvironment,
  email: string,
  method: 'access' | 'dev',
): Effect.fn.Return<BrowserPrincipal, unknown, SecureRandom.SecureRandom> {
  const user = yield* upsertUserByEmail(email, env.DB, method === 'access' ? env.KV : undefined)
  yield* ensureUserProvisioned(env, user)
  return { user, auth: { kind: 'human', method } }
}, Effect.uninterruptible)

export const authenticateAccessJwt = Effect.fn('authenticateAccessJwt')(function* (
  jwt: string,
  env: BrowserAuthEnvironment,
): Effect.fn.Return<BrowserPrincipal, unknown, BrowserAuthServices> {
  const parts = jwt.split('.')
  const claims = { audience: env.CF_ACCESS_AUDIENCE, issuer: `https://${env.CF_ACCESS_TEAM_DOMAIN}` }
  if (!validJwtPayload(parts, claims)) {
    return yield* Effect.fail(new BrowserAuthenticationError(HTTP_UNAUTHORIZED, 'Invalid Access token'))
  }
  const keys = yield* getCfAccessKeys(env)
  const verified = yield* verifyJwtPayload(jwt, keys, claims)
  // Retry verification only if the rate-limited refresh supplies different signing keys.
  const freshKeys = verified ? undefined : yield* getCfAccessKeys(env, { forceRefresh: true })
  const result = freshKeys && freshKeys !== keys ? yield* verifyJwtPayload(jwt, freshKeys, claims) : verified
  if (!result) {
    return yield* Effect.fail(new BrowserAuthenticationError(HTTP_UNAUTHORIZED, 'Invalid Access token'))
  }
  return yield* provisionBrowserPrincipal(env, result.email, 'access')
})
export const authenticateDevelopment = Effect.fn('authenticateDevelopment')(function* (
  env: BrowserAuthEnvironment,
): Effect.fn.Return<BrowserPrincipal | undefined, unknown, SecureRandom.SecureRandom> {
  if (env.ENVIRONMENT !== 'development' || !isNonEmptyText(env.DEV_USER_EMAIL)) {
    return undefined
  }
  return yield* provisionBrowserPrincipal(env, env.DEV_USER_EMAIL, 'dev')
})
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
 * @returns The verified Access principal or the configured development principal.
 */
export const authenticateBrowser = Effect.fn('authenticateBrowser')(function* (
  request: Request,
  env: BrowserAuthEnvironment,
): Effect.fn.Return<BrowserPrincipal, unknown, BrowserAuthServices> {
  const jwt =
    request.headers.get('Cf-Access-Jwt-Assertion') ??
    parseCookie(request.headers.get('cookie') ?? '', 'CF_Authorization')
  if (Predicate.isNotNullish(jwt) && String.isNonEmpty(jwt)) {
    return yield* authenticateAccessJwt(jwt, env)
  }
  const principal = yield* authenticateDevelopment(env)
  if (principal) {
    return principal
  }
  return yield* Effect.fail(new BrowserAuthenticationError(HTTP_UNAUTHORIZED, 'Unauthorized'))
})
export const resetAuthCachesForTests = function resetAuthCachesForTests(): void {
  certsCache.keys.invalidate(CERTS_CACHE_KEY)
  inMemoryUserCache.clear()
}
