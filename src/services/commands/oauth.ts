import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import { Effect, Iterable, Number, Predicate, identity } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { relyingPartyHost } from '#contracts/oauth-consent.ts'
import type { ConsentWorkspace } from '#contracts/oauth-consent.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { NotFoundError } from './errors.ts'
import type { ServiceCtx } from './types.ts'

export {
  describeScope,
  grantedScopes,
  isLoopbackOnlyClient,
  OAuthRequestError,
  parseConsentRequest,
  relyingPartyHost,
  workspaceIdFromResource,
  type ConsentRequest,
  type ConsentWorkspace,
} from '#contracts/oauth-consent.ts'

/**
 * Missing workspaces and missing membership are indistinguishable to the consent screen.
 *
 * @param {D1Database} db Database that stores workspaces and memberships.
 * @param {string} userId User requesting consent.
 * @param {string} workspaceId Workspace selected for the grant.
 * @returns {Promise<ConsentWorkspace | undefined>} The workspace and member role, if both exist.
 */
export const lookupConsentWorkspace = async function lookupConsentWorkspace(
  db: D1Database,
  userId: string,
  workspaceId: string,
): Promise<ConsentWorkspace | undefined> {
  const row = await db
    .prepare(`SELECT w.id, w.name, w.slug, m.role
    FROM workspaces w LEFT JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = ? WHERE w.id = ?`)
    .bind(userId, workspaceId)
    .first<{ id: string; name: string; slug: string; role: string | null }>()
  if (!isNonEmptyText(row?.role)) {
    return undefined
  }
  return fieldsInOrder([
    ['id', row.id],
    ['name', row.name],
    ['slug', row.slug],
    ['role', row.role],
  ])
}

export type ConnectorGrant = Readonly<{
  id: string
  client: string
  clientId: string
  scopes: string[]
  grantedAt: number
  expiresAt: number
}>
const FIRST_GRANT_PAGE = 1
const GRANT_PAGE_SIZE = 100
const GRANT_MAX_PAGES = 5

/**
 * Grants are personal credentials, scoped to their consenting user and workspace. Bound the KV page walk.
 *
 * @param {OAuthHelpers} api OAuth provider helpers for listing grants.
 * @param {string} userId User who granted consent.
 * @param {string} workspaceId Workspace that the grants can access.
 * @returns {Effect.Effect<ConnectorGrant[], unknown>} Redeemed grants from the scanned pages, newest first.
 */
export const listConnectorGrants = Effect.fn('listConnectorGrants')(function* (
  api: OAuthHelpers,
  userId: string,
  workspaceId: string,
): Effect.fn.Return<ConnectorGrant[], unknown> {
  const grants: ConnectorGrant[] = []
  const collectPage = (page: number, cursor?: string): Effect.Effect<void, unknown> =>
    Effect.gen(function* () {
      const result = yield* Effect.tryPromise({
        catch: identity,
        try: async () => api.listUserGrants(userId, { limit: GRANT_PAGE_SIZE, cursor }),
      })
      Iterable.forEach(result.items, (grant) => {
        const metadata: unknown = grant.metadata
        if (!Predicate.hasProperty(metadata, 'workspaceId') || metadata.workspaceId !== workspaceId) {
          return
        }
        // An unredeemed authorization code is pending, not a live connector. Keep the provider's finite refresh TTL.
        if (Predicate.isNullish(grant.expiresAt)) {
          return
        }
        grants.push({
          id: grant.id,
          client: relyingPartyHost(grant.clientId),
          clientId: grant.clientId,
          scopes: grant.scope,
          grantedAt: grant.createdAt,
          expiresAt: grant.expiresAt,
        })
      })
      if (isNonEmptyText(result.cursor) && page < GRANT_MAX_PAGES) {
        yield* collectPage(Number.increment(page), result.cursor)
      }
    })
  yield* collectPage(FIRST_GRANT_PAGE)
  return grants.toSorted((left, right) => right.grantedAt - left.grantedAt)
})

/**
 * The provider enforces user ownership. This lookup additionally prevents cross-workspace revocation.
 *
 * @param {OAuthHelpers} api OAuth provider helpers for listing and revoking grants.
 * @param {Pick<ServiceCtx, 'userId' | 'workspaceId'>} ctx The authenticated user and workspace in which the grant must be visible.
 * @param {string} grantId Provider identifier of the grant to revoke.
 * @returns {Effect.Effect<{ ok: true }, unknown>} An acknowledgment after the provider revokes the grant.
 */
export const revokeConnectorGrant = Effect.fn('revokeConnectorGrant')(function* (
  api: OAuthHelpers,
  { userId, workspaceId }: Pick<ServiceCtx, 'userId' | 'workspaceId'>,
  grantId: string,
): Effect.fn.Return<{ ok: true }, unknown> {
  const grants = yield* listConnectorGrants(api, userId, workspaceId)
  if (!grants.some((grant) => grant.id === grantId)) {
    return yield* Effect.fail(new NotFoundError('Connector not found'))
  }
  yield* Effect.tryPromise({ catch: identity, try: async () => api.revokeGrant(grantId, userId) })
  return { ok: true }
})
