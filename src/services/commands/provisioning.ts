import { BrowserCrypto } from '@effect/platform-browser'
import { and, eq } from 'drizzle-orm'
import { Effect, Function, String, Iterable, Predicate, Result } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { trimNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochMilliseconds, currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'
import type { Env } from '#types'

import { commandUuid } from './command-uuid.ts'
import { ConflictError } from './errors.ts'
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
const isRemovalTombstoned = async function isRemovalTombstoned(
  orm: ReturnType<typeof drizzle>,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const row = await orm
    .select({ workspaceId: schema.provisioningRemovals.workspaceId })
    .from(schema.provisioningRemovals)
    .where(
      and(eq(schema.provisioningRemovals.workspaceId, workspaceId), eq(schema.provisioningRemovals.userId, userId)),
    )
    .get()
  return Boolean(row)
}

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
  /*
   * Safe default for public self-hosting (PROJ-193): invite-only. When AUTO_JOIN_ROLE
   * is unset we do NOT auto-join CF-Access-admitted users — an operator who wants
   * open auto-join must opt in explicitly (e.g. AUTO_JOIN_ROLE=viewer). This prevents
   * a fresh public instance from silently granting every admitted user read access to
   * the default workspace.
   */
  const choice = (raw ?? 'none').trim().toLowerCase()
  if (choice === 'none') {
    return undefined
  }
  return VALID_ROLES.find((role) => role === choice) ?? 'viewer'
}

/**
 * Parse WORKSPACE_DOMAIN_MAP — a JSON object mapping an email domain to the
 * workspace its (non-admin) users are confined to, e.g.
 *   {"example.com": {"slug": "example-team", "role": "member"}}
 * Invalid entries are skipped; a malformed value yields an empty map (so the
 * default-workspace behaviour applies, never a crash).
 *
 * @param {unknown} value The decoded entry for one email domain.
 * @returns { {slug: string, role: Role} | undefined } The workspace and normalized role, or undefined for an invalid entry.
 */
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

/**
 * Make `user` an `owner` of the given workspace, whether or not they're already a member.
 *
 * One upsert, no preceding read. The role provisionAdmin holds comes from a join taken
 * several awaits earlier, so acting on it would be a lost update: if a membership row
 * appeared in the meantime (an invite, or another isolate provisioning the same admin) an
 * insert-if-absent would be silently discarded and leave the admin under-privileged —
 * previously self-healing on the next request, but now cached for the whole TTL.
 *
 * @param {ReturnType<typeof drizzle>} orm The Drizzle connection used for workspace writes.
 * @param {string} workspaceId The workspace where the admin can receive ownership.
 * @param {string} userId The admin user ID.
 */
const grantOwner = async function grantOwner(
  orm: ReturnType<typeof drizzle>,
  workspaceId: string,
  userId: string,
): Promise<void> {
  /*
   * PROJ-436: an owner who was explicitly removed from this workspace stays removed,
   * even though they're still an admin instance-wide.
   */
  if (await isRemovalTombstoned(orm, workspaceId, userId)) {
    return
  }
  await orm
    .insert(schema.workspaceMembers)
    .values(
      fieldsInOrder([
        ['workspaceId', workspaceId],
        ['userId', userId],
        ['role', 'owner'],
        ['joinedAt', currentEpochSeconds()],
      ]),
    )
    .onConflictDoUpdate({
      target: [schema.workspaceMembers.workspaceId, schema.workspaceMembers.userId],
      set: { role: 'owner' },
    })
}

const defaultWorkspaceSlug = (env: ProvisioningEnvironment): string =>
  trimNonEmptyText(env.DEFAULT_WORKSPACE_SLUG) ?? 'projektor'

/**
 * Provision an admin: they own EVERY workspace on this instance. The first admin to log in
 * also bootstraps the default workspace if it doesn't exist yet (first-run).
 *
 * @param {ReturnType<typeof drizzle>} orm The Drizzle connection used for workspace writes.
 * @param {ProvisioningEnvironment} env The provisioning configuration and storage bindings.
 * @param {string} userId The signed-in instance administrator ID.
 */
const provisionAdmin = Effect.fn('provisionAdmin')(function* (
  orm: ReturnType<typeof drizzle>,
  env: ProvisioningEnvironment,
  userId: string,
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  const slug = defaultWorkspaceSlug(env)
  /*
   * PROJ-433: every workspace plus this admin's role in each, in one query. The previous
   * shape read the workspace list and then looped a per-workspace membership SELECT, so
   * the cost of an already-provisioned admin grew with the number of workspaces. Steady
   * state is now this single read and no writes.
   */
  const rows = yield* Effect.tryPromise({
    try: async () =>
      orm
        .select(
          fieldsInOrder([
            ['id', schema.workspaces.id],
            ['slug', schema.workspaces.slug],
            ['role', schema.workspaceMembers.role],
          ]),
        )
        .from(schema.workspaces)
        .leftJoin(
          schema.workspaceMembers,
          and(
            eq(schema.workspaceMembers.workspaceId, schema.workspaces.id),
            eq(schema.workspaceMembers.userId, userId),
          ),
        )
        .all(),
    catch: Function.identity,
  })

  /*
   * First-run bootstrap: initializeWorkspace inserts the caller as `owner` and seeds default
   * task types/statuses. Only reachable once per instance, so the extra read it costs
   * never lands on the warm path.
   */
  if (!rows.some((row) => row.slug === slug)) {
    const name = trimNonEmptyText(env.DEFAULT_WORKSPACE_NAME) ?? 'Projektor'
    // Another admin may have created the workspace since the last query.
    yield* initializeWorkspace(env.DB, userId, { name, slug }).pipe(
      Effect.catchIf(
        (error) => error instanceof ConflictError,
        () => Effect.void,
      ),
    )
    const created = yield* Effect.tryPromise({
      try: async () =>
        orm.select({ id: schema.workspaces.id }).from(schema.workspaces).where(eq(schema.workspaces.slug, slug)).get(),
      catch: Function.identity,
    })
    if (created) {
      yield* Effect.tryPromise({ try: async () => grantOwner(orm, created.id, userId), catch: Function.identity })
    }
  }

  /*
   * Admins own every workspace, including migrated ones they didn't create. The role here
   * only decides whether a write is worth issuing; grantOwner is correct either way.
   */
  yield* Effect.forEach(
    rows.filter((row) => row.role !== 'owner'),
    (row) => Effect.tryPromise({ try: async () => grantOwner(orm, row.id, userId), catch: Function.identity }),
    { discard: true },
  )
})

/*
 * PROJ-433: this is reached on every authenticated request, not on a login event —
 * Cloudflare Access mints its cookie at the edge, so the Worker only ever sees an
 * already-valid JWT and there is no login to hang the work off. Its inputs (ADMIN_EMAILS,
 * AUTO_JOIN_ROLE, WORKSPACE_DOMAIN_MAP) are fixed until redeploy and the work is
 * idempotent, so re-running it per request bought nothing but D1 latency. Remember that it
 * ran instead: isolate-local, with KV behind it for cold isolates — the same two-layer
 * shape middleware/auth.ts already uses for Access keys and users (PROJ-354).
 */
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

/**
 * Test-only: drop the isolate-local marker. Module state outlives an individual test, so
 * without this a test that provisions the same user twice would silently skip the second
 * run and assert against the first one's writes.
 */
export const resetProvisioningCacheForTests = function resetProvisioningCacheForTests(): void {
  inMemoryProvisionedCache.clear()
}

/**
 * Test-only: forget a specific user in *both* layers, so the next call really re-provisions.
 * Clearing the isolate-local map alone isn't enough — the KV marker would still short-circuit.
 *
 * @param {ProvisioningEnvironment} env The provisioning configuration and storage bindings.
 * @param {string} userId The test user whose cached provisioning markers must be cleared.
 */
export const forgetProvisionedForTests = async function forgetProvisionedForTests(
  env: ProvisioningEnvironment,
  userId: string,
): Promise<void> {
  inMemoryProvisionedCache.delete(userId)
  await env.KV.delete(provisionedKey(userId))
}

const joinWorkspaceIfEligible = async function joinWorkspaceIfEligible(
  orm: ReturnType<typeof drizzle>,
  userId: string,
  workspace: { slug: string; role: Role },
): Promise<boolean> {
  const ws = await orm
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, workspace.slug))
    .get()
  if (!ws) {
    return false
  }
  if (await isRemovalTombstoned(orm, ws.id, userId)) {
    return true
  }
  await orm
    .insert(schema.workspaceMembers)
    .values(
      fieldsInOrder([
        ['workspaceId', ws.id],
        ['userId', userId],
        ['role', workspace.role],
        ['joinedAt', currentEpochSeconds()],
      ]),
    )
    .onConflictDoNothing()
  return true
}

const runProvisioning = Effect.fn('runProvisioning')(function* (
  env: ProvisioningEnvironment,
  user: { id: string; email: string },
): Effect.fn.Return<boolean, unknown, SecureRandom.SecureRandom> {
  const isAdmin = parseEmailSet(env.ADMIN_EMAILS).has(user.email.toLowerCase())

  const orm = drizzle(env.DB, { schema })

  // Admins own everything — bootstrap the default workspace if needed, then own all workspaces.
  if (isAdmin) {
    yield* provisionAdmin(orm, env, user.id)
    return true
  }

  /*
   * Domain confinement: a non-admin whose email domain is mapped joins ONLY the mapped
   * workspace (never the default), so membership-scoped reads naturally confine them to it.
   */
  const mapped = resolveDomainMapping(env.WORKSPACE_DOMAIN_MAP, user.email)
  if (mapped) {
    return yield* Effect.tryPromise({
      try: async () => joinWorkspaceIfEligible(orm, user.id, mapped),
      catch: Function.identity,
    })
  }

  // Plain non-admin: auto-join the default workspace at AUTO_JOIN_ROLE, if it exists.
  const role = resolveAutoJoinRole(env.AUTO_JOIN_ROLE)
  if (!role) {
    // Auto-join disabled — settled by config, nothing to retry
    return true
  }

  return yield* Effect.tryPromise({
    try: async () => joinWorkspaceIfEligible(orm, user.id, { slug: defaultWorkspaceSlug(env), role }),
    catch: Function.identity,
  })
})

/**
 * Idempotent, config-driven provisioning for a Cloudflare Access (browser) identity.
 *
 * Cloudflare Access (backed by the Entra email list) is the gate — it decides *who* may log
 * in. This decides *what they get* once inside:
 *   - email ∈ ADMIN_EMAILS  → `owner` of EVERY workspace. The FIRST admin to log in also
 *                             creates the default workspace if it doesn't exist yet (first-run).
 *   - domain-mapped non-admin → confined to the single mapped workspace (never the default).
 *   - otherwise             → an unset AUTO_JOIN_ROLE or `none` keeps access invite-only.
 *                             Other values enable auto-join in the default workspace.
 *                             An unrecognized value assigns the `viewer` role.
 *
 * Non-admins who log in before any workspace exists simply get no membership yet (they will
 * 403 on workspace routes) until an admin has bootstrapped the default workspace.
 *
 * API-token / MCP auth never reaches here — those identities are provisioned explicitly when
 * the token is minted, so we leave them untouched.
 *
 * Runs at most once per user per TTL — up to 2× PROVISIONED_LOCAL_TTL_MS in the worst case,
 * since a KV hit re-extends the isolate-local marker. An admin therefore picks up ownership
 * of a workspace someone *else* created within that window rather than on their very next
 * request; a workspace they create themselves makes them owner immediately, via
 * initializeWorkspace. Changing AUTO_JOIN_ROLE or WORKSPACE_DOMAIN_MAP likewise takes up to
 * that long to affect an already-marked user — the KV marker outlives a redeploy.
 *
 * PROJ-436: removeMember (services/workspaces.ts) tombstones the removal in
 * provisioning_removals, and grantOwner / the domain-map and auto-join paths above all check
 * it before re-adding — so a config match (ADMIN_EMAILS, AUTO_JOIN_ROLE, WORKSPACE_DOMAIN_MAP)
 * no longer undoes an explicit removal. inviteMember clears the tombstone.
 *
 * @param {ProvisioningEnvironment} env The provisioning configuration and storage bindings.
 * @param { {id: string, email: string} } user The authenticated user eligible for provisioning.
 */
export const ensureUserProvisioned = Effect.fn('ensureUserProvisioned')(
  function* (
    env: ProvisioningEnvironment,
    user: { id: string; email: string },
  ): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
    if (yield* Effect.promise(async () => alreadyProvisioned(env, user.id))) {
      return
    }
    /*
     * Only remember runs that reached a settled outcome. Bailing because a workspace hasn't
     * been bootstrapped yet is transient — caching it would leave that user unprovisioned
     * for the whole TTL after an admin finally creates it.
     */
    if (yield* runProvisioning(env, user)) {
      yield* Effect.promise(async () => markProvisioned(env, user.id))
    }
  },
  Effect.provide(BrowserCrypto.layerSecureRandom),
  Effect.uninterruptible,
)

/**
 * PROJ-373: idempotently join the shared anonymous "public viewer" user (see
 * middleware/auth.ts's PUBLIC_READ_ONLY path) to the default workspace as
 * `viewer`. Deliberately hardcoded to `viewer` — unlike AUTO_JOIN_ROLE, this
 * has no configurable role; anonymous access is read-only or it doesn't exist.
 * A no-op until an admin has bootstrapped the default workspace.
 *
 * Cached like ensureUserProvisioned above, and for the same reason: with PUBLIC_READ_ONLY
 * on this is the hot path for every anonymous request. There is exactly one public-viewer
 * identity, so the marker is shared by all of them.
 */
/*
 * PROJ-581: the group the public viewer is placed in. Project access stays default-deny
 * (PROJ-311) for the public viewer exactly as for any other viewer: an admin publishes a
 * project to anonymous visitors by granting it to this group — nothing is public by
 * default. Bumping the marker suffix re-runs provisioning for deploys provisioned before
 * the group existed.
 */
export const PUBLIC_VIEWERS_GROUP_NAME = 'Public viewers'
const PUBLIC_VIEWER_MARKER_SUFFIX = ':public-v2'

export const provisionPublicViewer = Effect.fn('provisionPublicViewer')(
  function* (
    env: ProvisioningEnvironment,
    user: Readonly<{ id: string }>,
  ): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
    const marker = `${user.id}${PUBLIC_VIEWER_MARKER_SUFFIX}`
    if (yield* Effect.promise(async () => alreadyProvisioned(env, marker))) {
      return
    }

    const slug = defaultWorkspaceSlug(env)
    const orm = drizzle(env.DB, { schema })

    const ws = yield* Effect.promise(async () =>
      orm.select({ id: schema.workspaces.id }).from(schema.workspaces).where(eq(schema.workspaces.slug, slug)).get(),
    )
    if (!ws) {
      return
    }

    yield* Effect.promise(async () =>
      orm
        .insert(schema.workspaceMembers)
        .values(
          fieldsInOrder([
            ['workspaceId', ws.id],
            ['userId', user.id],
            ['role', 'viewer'],
            ['joinedAt', currentEpochSeconds()],
          ]),
        )
        .onConflictDoNothing(),
    )

    const now = currentEpochSeconds()
    const insertGroup = orm
      .insert(schema.userGroups)
      .values(
        fieldsInOrder([
          ['id', yield* commandUuid],
          ['workspaceId', ws.id],
          ['name', PUBLIC_VIEWERS_GROUP_NAME],
          [
            'description',
            'Anonymous PUBLIC_READ_ONLY visitors. Grant a project to this group to publish it read-only.',
          ],
          ['createdAt', now],
        ]),
      )
      .onConflictDoNothing()
    yield* Effect.promise(async () => insertGroup)
    const group = yield* Effect.promise(async () =>
      orm
        .select({ id: schema.userGroups.id })
        .from(schema.userGroups)
        .where(and(eq(schema.userGroups.workspaceId, ws.id), eq(schema.userGroups.name, PUBLIC_VIEWERS_GROUP_NAME)))
        .get(),
    )
    if (group) {
      yield* Effect.promise(async () =>
        orm
          .insert(schema.userGroupMembers)
          .values(
            fieldsInOrder([
              ['groupId', group.id],
              ['userId', user.id],
              ['addedBy', user.id],
              ['addedAt', now],
            ]),
          )
          .onConflictDoNothing(),
      )
    }
    yield* Effect.promise(async () => markProvisioned(env, marker))
  },
  Effect.provide(BrowserCrypto.layerSecureRandom),
  Effect.uninterruptible,
)
