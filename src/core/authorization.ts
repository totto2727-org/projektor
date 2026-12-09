import { Effect, Predicate, Result, Schema, identity } from 'effect'
import type { Digest } from 'effect/crypto'

import { parseFileClaimTtlSeconds } from '#commands/file-claims.ts'
import { provisionPublicViewer } from '#commands/provisioning.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { CoreActor } from '#contracts/api-auth.ts'
import type { VerifiedApiOauthGrant } from '#contracts/api-auth.ts'
import { capabilityForOAuthScope, parseScopes, tokenAllows } from '#contracts/auth-scopes.ts'
import type { Capability } from '#contracts/auth-scopes.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_UNAUTHORIZED } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { sha256Hex } from '#contracts/sha256.ts'
import {
  MILLISECONDS_PER_SECOND,
  SECONDS_PER_MINUTE,
  currentEpochMilliseconds,
  currentEpochSeconds,
} from '#contracts/time.ts'
import {
  authenticateAccessJwt,
  authenticateDevelopment,
  BrowserAuthenticationError,
  upsertUserByEmail,
} from '#services/authentication.ts'
import type { AuthUser, BrowserAuthServices } from '#services/authentication.ts'
import type { AuthInfo } from '#types'

import { coreFailure, coreFailureFromStatus, newCoreOccurrenceId } from './contract.ts'
import type { CoreEnvironment } from './environment.ts'

export { CoreActor, decodeCoreActorHeader } from '#contracts/api-auth.ts'

export interface CorePrincipal {
  user: AuthUser
  auth: AuthInfo & Readonly<{ workspaceId?: string }>
  tokenWorkspaceId?: string
  tokenScopes?: string[]
}

export const requireCoreCapability = function requireCoreCapability(
  principal: CorePrincipal,
  requiredCapability: Capability,
): Effect.Effect<void, ReturnType<typeof coreFailure>> {
  if (Predicate.isNotNullish(principal.tokenScopes) && !tokenAllows(principal.tokenScopes, requiredCapability)) {
    return Effect.fail(coreFailure(HTTP_FORBIDDEN, `Token lacks '${requiredCapability}' scope`))
  }
  if (principal.auth.method === 'public' && requiredCapability !== 'read') {
    return Effect.fail(coreFailure(HTTP_FORBIDDEN, 'Forbidden'))
  }
  return Effect.void
}

const OAUTH_BEARER_PART_COUNT = 3
const TOKEN_USAGE_WRITE_INTERVAL_SECONDS = SECONDS_PER_MINUTE
const PUBLIC_VIEWER_EMAIL = 'public-viewer@projektor.local'
const RoleSchema = Schema.Literals(['owner', 'admin', 'member', 'viewer'])
const decodeActor = Schema.decodeUnknownResult(CoreActor)
const decodeRole = Schema.decodeUnknownResult(RoleSchema)

const reportTokenAuditFailure = (cause: unknown): void => {
  hostDiagnostics.error('[core]', {
    operation: 'tokenAudit',
    occurrenceId: newCoreOccurrenceId(),
    cause,
  })
}

const observeTokenAudit = (write: () => Promise<D1Result>): Effect.Effect<D1Result | undefined> =>
  Effect.tryPromise({ try: write, catch: identity }).pipe(
    Effect.match({
      onSuccess: identity,
      onFailure: (error): D1Result | undefined => {
        reportTokenAuditFailure(error)
        return undefined
      },
    }),
  )

const authenticateOpaqueToken = Effect.fn('authenticateOpaqueToken')(function* (
  token: string,
  env: CoreEnvironment,
): Effect.fn.Return<CorePrincipal, unknown, Digest.Digest> {
  const hash = yield* sha256Hex(token)
  const row = yield* Effect.tryPromise({
    try: async () =>
      env.DB.prepare(`SELECT at.id, at.workspace_id, at.expires_at, at.scopes, at.last_used_at,
    u.id AS user_id, u.email, u.name FROM api_tokens at LEFT JOIN users u ON u.id = at.user_id
    WHERE at.token_hash = ?`)
        .bind(hash)
        .first<{
          id: string
          workspace_id: string | null
          expires_at: number | null
          scopes: string | null
          last_used_at: number | null
          user_id: string | null
          email: string | null
          name: string | null
        }>(),
    catch: identity,
  })
  if (!isNonEmptyText(row?.user_id) || !isNonEmptyText(row.email) || Predicate.isNullish(row.name)) {
    return yield* Effect.fail(coreFailure(HTTP_UNAUTHORIZED, 'Unauthorized'))
  }
  if (Predicate.isNotNullish(row.expires_at) && row.expires_at < currentEpochMilliseconds() / MILLISECONDS_PER_SECOND) {
    return yield* Effect.fail(coreFailure(HTTP_UNAUTHORIZED, 'Token expired'))
  }
  const scopes = parseScopes(row.scopes)
  const now = currentEpochSeconds()
  const lastUsedAt = row.last_used_at
  if (Predicate.isNullish(lastUsedAt) || !lastUsedAt || now - lastUsedAt >= TOKEN_USAGE_WRITE_INTERVAL_SECONDS) {
    const runAudit = async (): Promise<D1Result> =>
      env.DB.prepare('UPDATE api_tokens SET last_used_at = ? WHERE token_hash = ?').bind(now, hash).run()
    if (env.invocation) {
      env.invocation.waitUntil(
        (async () => {
          try {
            await runAudit()
          } catch (error) {
            reportTokenAuditFailure(error)
          }
        })(),
      )
    } else {
      yield* observeTokenAudit(runAudit)
    }
  }
  const workspaceId = row.workspace_id
  return {
    user: { id: row.user_id, email: row.email, name: row.name },
    auth: {
      kind: 'agent',
      method: token.startsWith('pk_') ? 'pk' : 'pat',
      credentialId: row.id,
      scopes,
      ...(Predicate.isNotNullish(workspaceId) ? { workspaceId } : undefined),
    },
    ...(Predicate.isNotNullish(workspaceId) ? { tokenWorkspaceId: workspaceId } : undefined),
    tokenScopes: scopes,
  }
})

const browserAuthFailure = (failure: unknown): unknown =>
  failure instanceof BrowserAuthenticationError ? coreFailureFromStatus(failure) : failure

const authenticateVerifiedGrant = Effect.fn('authenticateVerifiedGrant')(function* (
  env: CoreEnvironment,
  grant: typeof VerifiedApiOauthGrant.Type,
  actor: CoreActor,
): Effect.fn.Return<CorePrincipal, unknown> {
  const user = yield* Effect.tryPromise({
    try: async () =>
      env.DB.prepare('SELECT id, email, name FROM users WHERE id = ?').bind(grant.userId).first<AuthUser>(),
    catch: identity,
  })
  if (!user || user.email !== grant.email) {
    return yield* Effect.fail(coreFailure(HTTP_UNAUTHORIZED, 'Unauthorized'))
  }
  const scopes = grant.scopes.map(capabilityForOAuthScope).filter((scope) => Predicate.isNotNullish(scope))
  const parts = actor.bearer?.split(':')
  const credentialId = grant.credentialId ?? (parts?.length === OAUTH_BEARER_PART_COUNT ? parts[1] : undefined)
  return fieldsInOrder([
    ['user', user],
    [
      'auth',
      {
        kind: 'agent',
        method: 'oauth',
        credentialId,
        clientId: grant.clientId,
        scopes,
        workspaceId: grant.workspaceId,
      },
    ],
    ['tokenWorkspaceId', grant.workspaceId],
    ['tokenScopes', scopes],
  ])
})

const resolveUnauthenticatedPrincipal = Effect.fn('resolveUnauthenticatedPrincipal')(function* (
  env: CoreEnvironment,
  url: URL,
): Effect.fn.Return<CorePrincipal, unknown, BrowserAuthServices> {
  // MCP must challenge unauthenticated connectors even when the UI dev bypass is on.
  if (!/^\/mcp\/[^/]+$/u.test(url.pathname)) {
    const principal = yield* authenticateDevelopment(env)
    if (principal) {
      return principal
    }
  }
  if (['true', '1', 'yes'].includes(env.PUBLIC_READ_ONLY?.trim().toLowerCase() ?? '')) {
    const user = yield* upsertUserByEmail(PUBLIC_VIEWER_EMAIL, env.DB, env.KV)
    yield* provisionPublicViewer(env, user)
    return fieldsInOrder([
      ['user', user],
      ['auth', { kind: 'human', method: 'public' }],
    ])
  }
  return yield* Effect.fail(coreFailure(HTTP_UNAUTHORIZED, 'Unauthorized'))
})

/**
 * Re-run on every operation. A returned principal is data, not a reusable capability.
 *
 * @param {CoreActor} input Request identity and credentials supplied by the calling adapter.
 * @param {CoreEnvironment} env Core authentication configuration and bindings.
 * @returns {Effect.Effect<CorePrincipal, unknown, BrowserAuthServices>} The authenticated user and their current credential restrictions.
 */
export const resolveCorePrincipal = function resolveCorePrincipal(
  input: CoreActor,
  env: CoreEnvironment,
): Effect.Effect<CorePrincipal, unknown, BrowserAuthServices | Digest.Digest> {
  return Effect.gen(function* () {
    const request = Result.try(() => {
      const actor = Result.getOrThrow(decodeActor(input))
      return { actor, url: new URL(actor.requestUrl) }
    })
    if (Result.isFailure(request)) {
      return yield* Effect.fail(coreFailure(HTTP_BAD_REQUEST, 'Invalid authentication request'))
    }
    const { actor, url } = request.success

    // Provider admission precedes opaque bearer lookup, as it does in the public API.
    if (actor.verifiedOauthGrant) {
      return yield* authenticateVerifiedGrant(env, actor.verifiedOauthGrant, actor)
    }

    if (Predicate.isNotNullish(actor.accessJwt)) {
      return yield* authenticateAccessJwt(actor.accessJwt, env).pipe(Effect.mapError(browserAuthFailure))
    }

    if (Predicate.isNotNullish(actor.bearer)) {
      return yield* authenticateOpaqueToken(actor.bearer, env)
    }

    return yield* resolveUnauthenticatedPrincipal(env, url)
  })
}

/**
 * Build local capabilities only after current credential confinement and membership checks.
 *
 * @param {CoreActor} actor Request identity and credentials for the operation.
 * @param {{ workspaceId: string; requiredCapability: Capability }} access Workspace and capability required by the operation.
 * @param {CoreEnvironment} env Core configuration and local service bindings.
 * @returns {Effect.Effect<ServiceCtx, unknown, BrowserAuthServices>} The service context for the authorized workspace and current principal.
 */
export const resolveCoreServiceCtx = function resolveCoreServiceCtx(
  actor: CoreActor,
  access: { workspaceId: string; requiredCapability: Capability },
  env: CoreEnvironment,
): Effect.Effect<ServiceCtx, unknown, BrowserAuthServices | Digest.Digest> {
  return Effect.gen(function* () {
    const { workspaceId, requiredCapability } = access
    const principal = yield* resolveCorePrincipal(actor, env)
    if (Predicate.isNotNullish(principal.tokenWorkspaceId) && principal.tokenWorkspaceId !== workspaceId) {
      return yield* Effect.fail(coreFailure(HTTP_FORBIDDEN, 'Forbidden'))
    }
    yield* requireCoreCapability(principal, requiredCapability)
    const row = yield* Effect.tryPromise({
      try: async () =>
        env.DB.prepare(`SELECT w.id, m.role FROM workspaces w LEFT JOIN workspace_members m
    ON m.workspace_id = w.id AND m.user_id = ? WHERE w.id = ?`)
          .bind(principal.user.id, workspaceId)
          .first<{ id: string; role: string | null }>(),
      catch: identity,
    })
    if (!row) {
      return yield* Effect.fail(coreFailure(HTTP_NOT_FOUND, 'Workspace not found'))
    }
    const decoded = decodeRole(row.role)
    if (Result.isFailure(decoded)) {
      return yield* Effect.fail(coreFailure(HTTP_FORBIDDEN, 'Forbidden'))
    }
    const role = decoded.success
    const fileClaimTtlSeconds = parseFileClaimTtlSeconds(env.FILE_CLAIM_TTL_SECONDS)
    return fieldsInOrder([
      ['db', env.DB],
      ['kv', env.KV],
      ['r2', env.R2],
      ['userId', principal.user.id],
      ['workspaceId', workspaceId],
      ['role', principal.auth.method === 'public' ? 'viewer' : role],
      ['auth', principal.auth],
      ['authKind', principal.auth.kind],
      ['workspaceHub', env.WORKSPACE_HUB],
      ['waitUntil', env.invocation?.waitUntil],
      ['config', { fileClaimTtlSeconds }],
    ])
  })
}
