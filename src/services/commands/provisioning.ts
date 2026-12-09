import { Effect, String, Iterable, Predicate, Result } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { trimNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochMilliseconds, currentEpochSeconds } from '#contracts/time.ts'
import { d1Queries } from '#db/reylo.ts'
import type { D1QueryRunner } from '#db/reylo.ts'
import type { DataQueryError } from '#services/errors.ts'
import type { Env } from '#types'

import { commandUuid } from './command-uuid.ts'
import { ConflictError } from './errors.ts'
import findGroupIdByNameQuery from './sql/find-group-id-by-name.sql'
import findProvisioningRemovalQuery from './sql/find-provisioning-removal.sql'
import findWorkspaceIdBySlugQuery from './sql/find-workspace-id-by-slug.sql'
import insertGroupIgnoreQuery from './sql/insert-group-ignore.sql'
import insertGroupMemberIgnoreQuery from './sql/insert-group-member-ignore.sql'
import insertWorkspaceMemberIgnoreQuery from './sql/insert-workspace-member-ignore.sql'
import listWorkspacesWithMemberRoleQuery from './sql/list-workspaces-with-member-role.sql'
import upsertWorkspaceMemberRoleQuery from './sql/upsert-workspace-member-role.sql'
import { initializeWorkspace } from './workspaces.ts'

/** Provisioning never needs the API's signing secret or file/OAuth bindings. */
export type ProvisioningEnvironment = Pick<
  Env,
  | 'DB'
  | 'KV'
  | 'ADMIN_EMAILS'
  | 'DEFAULT_WORKSPACE_SLUG'
  | 'DEFAULT_WORKSPACE_NAME'
  | 'AUTO_JOIN_ROLE'
  | 'WORKSPACE_DOMAIN_MAP'
>

/*
 * PROJ-436: an owner's explicit removeMember call is durable — provisioning must not
 * re-add a tombstoned (workspace, user) pair, even though ADMIN_EMAILS / AUTO_JOIN_ROLE /
 * WORKSPACE_DOMAIN_MAP would otherwise say they belong. inviteMember clears the tombstone.
 */
const isRemovalTombstoned = (
  queries: D1QueryRunner,
  workspaceId: string,
  userId: string,
): Effect.Effect<boolean, DataQueryError> =>
  queries
    .run('provisioning.isRemovalTombstoned', findProvisioningRemovalQuery, { userId, workspaceId })
    .pipe(Effect.map((row) => Predicate.isNotNullish(row)))

const VALID_ROLES = ['owner', 'admin', 'member', 'viewer'] as const
type Role = (typeof VALID_ROLES)[number]

const parseEmailSet = function parseEmailSet(raw?: string): Set<string> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  )
}

const resolveAutoJoinRole = function resolveAutoJoinRole(raw?: string): Role | undefined {
  const choice = (raw ?? 'none').trim().toLowerCase()
  if (choice === 'none') {
    return undefined
  }
  return VALID_ROLES.find((role) => role === choice) ?? 'viewer'
}

const parseDomainMapValue = function parseDomainMapValue(value: unknown): { slug: string; role: Role } | undefined {
  if (!Predicate.isObjectOrArray(value)) {
    return undefined
  }
  const slug = Predicate.hasProperty(value, 'slug') && Predicate.isString(value.slug) ? value.slug.trim() : ''
  const roleRaw =
    Predicate.hasProperty(value, 'role') && Predicate.isString(value.role) ? value.role.trim().toLowerCase() : 'member'
  const role = VALID_ROLES.find((candidate) => candidate === roleRaw) ?? 'member'
  if (!slug) {
    return undefined
  }
  return fieldsInOrder([
    ['slug', slug],
    ['role', role],
  ])
}

const parseDomainMap = function parseDomainMap(raw?: string): Map<string, { slug: string; role: Role }> {
  const map = new Map<string, { slug: string; role: Role }>()
  if (Predicate.isNullish(raw) || String.isEmpty(raw)) {
    return map
  }
  const parsed = Result.try((): unknown => JSON.parse(raw))
  if (Result.isFailure(parsed) || !Predicate.isObjectOrArray(parsed.success)) {
    return map
  }
  Iterable.forEach(Object.entries(parsed.success), ([domain, mapping]) => {
    const entry = parseDomainMapValue(mapping)
    const normalizedDomain = domain.trim().toLowerCase()
    if (entry && normalizedDomain) {
      map.set(normalizedDomain, entry)
    }
  })
  return map
}

const MISSING_DOMAIN_SEPARATOR = -1
const EMAIL_DOMAIN_SEPARATOR = '@'

const resolveDomainMapping = function resolveDomainMapping(
  raw: string | undefined,
  email: string,
): { slug: string; role: Role } | undefined {
  const at = email.lastIndexOf(EMAIL_DOMAIN_SEPARATOR)
  if (at === MISSING_DOMAIN_SEPARATOR) {
    return undefined
  }
  return parseDomainMap(raw).get(email.slice(at + EMAIL_DOMAIN_SEPARATOR.length).toLowerCase())
}

const grantOwner = Effect.fn('grantOwner')(function* (
  queries: D1QueryRunner,
  workspaceId: string,
  userId: string,
): Effect.fn.Return<void, DataQueryError> {
  if (yield* isRemovalTombstoned(queries, workspaceId, userId)) {
    return
  }
  yield* queries.run('provisioning.grantOwner', upsertWorkspaceMemberRoleQuery, {
    joinedAt: currentEpochSeconds(),
    role: 'owner',
    userId,
    workspaceId,
  })
})

const defaultWorkspaceSlug = (env: ProvisioningEnvironment): string =>
  trimNonEmptyText(env.DEFAULT_WORKSPACE_SLUG) ?? 'projektor'

const provisionAdmin = Effect.fn('provisionAdmin')(function* (
  queries: D1QueryRunner,
  env: ProvisioningEnvironment,
  userId: string,
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  const slug = defaultWorkspaceSlug(env)
  const rows = yield* queries.run('provisioning.listWorkspacesWithRole', listWorkspacesWithMemberRoleQuery, { userId })

  if (!rows.some((row) => row.slug === slug)) {
    const name = trimNonEmptyText(env.DEFAULT_WORKSPACE_NAME) ?? 'Projektor'
    yield* initializeWorkspace(env.DB, userId, { name, slug }).pipe(
      Effect.catchIf(
        (error) => error instanceof ConflictError,
        () => Effect.void,
      ),
    )
    const created = yield* queries.run('provisioning.findCreatedWorkspace', findWorkspaceIdBySlugQuery, { slug })
    if (created) {
      yield* grantOwner(queries, created.id, userId)
    }
  }

  yield* Effect.forEach(
    rows.filter((row) => row.role !== 'owner'),
    (row) => grantOwner(queries, row.id, userId),
    { discard: true },
  )
})

const inMemoryProvisionedCache = new Map<string, number>()
const PROVISIONED_LOCAL_TTL_MS = 300_000
const PROVISIONED_KV_TTL_SECS = 300

const provisionedKey = function provisionedKey(userId: string): string {
  return `provisioned:${userId}`
}

const alreadyProvisioned = async function alreadyProvisioned(
  env: ProvisioningEnvironment,
  userId: string,
): Promise<boolean> {
  const localExpiry = inMemoryProvisionedCache.get(userId)
  if (
    Predicate.isNotNullish(localExpiry) &&
    Predicate.isTruthy(localExpiry) &&
    localExpiry > currentEpochMilliseconds()
  ) {
    return true
  }

  try {
    const marker = await env.KV.get(provisionedKey(userId))
    if (Predicate.isNullish(marker) || String.isEmpty(marker)) {
      return false
    }
  } catch (error) {
    hostDiagnostics.error(`[provisioning] failed to read provisioned marker for ${userId} from KV:`, error)
    return false
  }
  inMemoryProvisionedCache.set(userId, currentEpochMilliseconds() + PROVISIONED_LOCAL_TTL_MS)
  return true
}

const markProvisioned = async function markProvisioned(env: ProvisioningEnvironment, userId: string): Promise<void> {
  inMemoryProvisionedCache.set(userId, currentEpochMilliseconds() + PROVISIONED_LOCAL_TTL_MS)
  try {
    await env.KV.put(provisionedKey(userId), '1', { expirationTtl: PROVISIONED_KV_TTL_SECS })
  } catch (error) {
    hostDiagnostics.error(
      `[provisioning] failed to cache provisioned marker for ${userId} in KV, continuing without it:`,
      error,
    )
  }
}

export const resetProvisioningCacheForTests = function resetProvisioningCacheForTests(): void {
  inMemoryProvisionedCache.clear()
}

export const forgetProvisionedForTests = async function forgetProvisionedForTests(
  env: ProvisioningEnvironment,
  userId: string,
): Promise<void> {
  inMemoryProvisionedCache.delete(userId)
  await env.KV.delete(provisionedKey(userId))
}

const joinWorkspaceIfEligible = Effect.fn('joinWorkspaceIfEligible')(function* (
  queries: D1QueryRunner,
  userId: string,
  workspace: { slug: string; role: Role },
): Effect.fn.Return<boolean, DataQueryError> {
  const ws = yield* queries.run('provisioning.findWorkspace', findWorkspaceIdBySlugQuery, { slug: workspace.slug })
  if (!ws) {
    return false
  }
  if (yield* isRemovalTombstoned(queries, ws.id, userId)) {
    return true
  }
  yield* queries.run('provisioning.joinWorkspace', insertWorkspaceMemberIgnoreQuery, {
    joinedAt: currentEpochSeconds(),
    role: workspace.role,
    userId,
    workspaceId: ws.id,
  })
  return true
})

const runProvisioning = Effect.fn('runProvisioning')(function* (
  env: ProvisioningEnvironment,
  user: { id: string; email: string },
): Effect.fn.Return<boolean, unknown, SecureRandom.SecureRandom> {
  const isAdmin = parseEmailSet(env.ADMIN_EMAILS).has(user.email.toLowerCase())
  const queries = d1Queries(env.DB)

  if (isAdmin) {
    yield* provisionAdmin(queries, env, user.id)
    return true
  }

  const mapped = resolveDomainMapping(env.WORKSPACE_DOMAIN_MAP, user.email)
  if (mapped) {
    return yield* joinWorkspaceIfEligible(queries, user.id, mapped)
  }

  const role = resolveAutoJoinRole(env.AUTO_JOIN_ROLE)
  if (!role) {
    return true
  }

  return yield* joinWorkspaceIfEligible(queries, user.id, { slug: defaultWorkspaceSlug(env), role })
})

export const ensureUserProvisioned = Effect.fn('ensureUserProvisioned')(function* (
  env: ProvisioningEnvironment,
  user: { id: string; email: string },
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  if (yield* Effect.promise(async () => alreadyProvisioned(env, user.id))) {
    return
  }
  if (yield* runProvisioning(env, user)) {
    yield* Effect.promise(async () => markProvisioned(env, user.id))
  }
}, Effect.uninterruptible)

export const PUBLIC_VIEWERS_GROUP_NAME = 'Public viewers'
const PUBLIC_VIEWER_MARKER_SUFFIX = ':public-v2'

export const provisionPublicViewer = Effect.fn('provisionPublicViewer')(function* (
  env: ProvisioningEnvironment,
  user: Readonly<{ id: string }>,
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  const marker = `${user.id}${PUBLIC_VIEWER_MARKER_SUFFIX}`
  if (yield* Effect.promise(async () => alreadyProvisioned(env, marker))) {
    return
  }

  const slug = defaultWorkspaceSlug(env)
  const queries = d1Queries(env.DB)

  const ws = yield* queries.run('provisionPublicViewer.findWorkspace', findWorkspaceIdBySlugQuery, { slug })
  if (!ws) {
    return
  }

  const now = currentEpochSeconds()
  yield* queries.run('provisionPublicViewer.insertMember', insertWorkspaceMemberIgnoreQuery, {
    joinedAt: now,
    role: 'viewer',
    userId: user.id,
    workspaceId: ws.id,
  })

  yield* queries.run('provisionPublicViewer.insertGroup', insertGroupIgnoreQuery, {
    createdAt: now,
    description: 'Anonymous PUBLIC_READ_ONLY visitors. Grant a project to this group to publish it read-only.',
    id: yield* commandUuid,
    name: PUBLIC_VIEWERS_GROUP_NAME,
    workspaceId: ws.id,
  })

  const group = yield* queries.run('provisionPublicViewer.findGroup', findGroupIdByNameQuery, {
    name: PUBLIC_VIEWERS_GROUP_NAME,
    workspaceId: ws.id,
  })
  if (group && Predicate.isNotNullish(group.id)) {
    yield* queries.run('provisionPublicViewer.insertGroupMember', insertGroupMemberIgnoreQuery, {
      addedAt: now,
      addedBy: user.id,
      groupId: group.id,
      userId: user.id,
    })
  }
  yield* Effect.promise(async () => markProvisioned(env, marker))
}, Effect.uninterruptible)
