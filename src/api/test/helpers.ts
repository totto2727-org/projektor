import { BrowserCrypto } from '@effect/platform-browser'
import type { PlatformError, Types } from 'effect'
import { Crypto, Effect, Option, Predicate } from 'effect'

import type { ServiceCtx } from '#commands/types.ts'
import { encodeHexBytes } from '#contracts/hex.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { SQLITE_FALSE, SQLITE_TRUE } from '#db/sqlite-boolean.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'

interface SeededPrincipal {
  user: Awaited<ReturnType<typeof seedUser>>
  token: string
}

export type FixtureId = ReturnType<typeof crypto.randomUUID>

const UUID_PREFIX_START = 0
const UUID_PREFIX_LENGTH = 8
const INITIAL_TASK_POSITION = 0
const ENDED_AGENT_HEARTBEAT_OFFSET_SECONDS = 1000

export interface JsonRpcResult<T = unknown> {
  jsonrpc: '2.0'
  id: unknown
  result: T
}
export interface JsonRpcError {
  jsonrpc: '2.0'
  id: unknown
  error: { code: number; message: string; data?: unknown }
}

const tokenDigest = (token: string): Effect.Effect<string, PlatformError.PlatformError, Crypto.Crypto> =>
  Crypto.Crypto.use((service) => service.digest('SHA-256', new TextEncoder().encode(token))).pipe(
    Effect.map(encodeHexBytes),
  )

export const hashToken = async function hashToken(token: string): Promise<string> {
  return runTestEffect(tokenDigest(token).pipe(Effect.provide(BrowserCrypto.layer)))
}

export const seedWorkspace = async function seedWorkspace(
  slug = `test-ws-${crypto.randomUUID().slice(UUID_PREFIX_START, UUID_PREFIX_LENGTH)}`,
): Promise<{ id: FixtureId; slug: string }> {
  const id = crypto.randomUUID()
  const now = currentEpochSeconds()
  await env.DB.prepare('INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, 'Test Workspace', slug, now)
    .run()
  return { id, slug }
}

export const seedUser = async function seedUser(email = 'user@example.com'): Promise<{ id: FixtureId; email: string }> {
  const id = crypto.randomUUID()
  const now = currentEpochSeconds()
  await env.DB.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, email, 'Test User', now)
    .run()
  return { id, email }
}

export const seedMember = async function seedMember(
  workspaceId: string,
  userId: string,
  role = 'member',
): Promise<void> {
  const now = currentEpochSeconds()
  await env.DB.prepare('INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)')
    .bind(workspaceId, userId, role, now)
    .run()
}

interface SeedTokenOptions {
  scopes?: string[]
  expiresAt?: number
}

const insertSeedToken = Effect.fn('insertSeedToken')(function* (
  workspaceId: string | null,
  userId: string,
  opts?: Readonly<SeedTokenOptions>,
) {
  const service = yield* Crypto.Crypto
  const raw = `tok_${(yield* service.randomUUIDv4()).replaceAll('-', '')}`
  const hash = yield* tokenDigest(raw)
  const now = currentEpochSeconds()
  const statement = env.DB.prepare(
    `INSERT INTO api_tokens (id, workspace_id, user_id, name, token_hash, scopes, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    yield* service.randomUUIDv4(),
    workspaceId,
    userId,
    Predicate.isNullish(workspaceId) ? 'test-user-token' : 'test-token',
    hash,
    JSON.stringify(opts?.scopes ?? ['*']),
    opts?.expiresAt ?? null,
    now,
  )
  yield* Effect.promise(async () => statement.run())
  return raw
})

export const seedToken = async function seedToken(
  workspaceId: string,
  userId: string,
  opts?: Readonly<SeedTokenOptions>,
): Promise<string> {
  return runTestEffect(insertSeedToken(workspaceId, userId, opts).pipe(Effect.provide(BrowserCrypto.layer)))
}

/**
 * Seed a user-scoped token (NULL workspace_id — valid across all the user's workspaces).
 *
 * @param {string} userId - The ID of the token owner.
 * @param {Readonly<{ scopes?: string[]; expiresAt?: number }>} opts - The token scopes and expiration time.
 * @returns {Promise<string>} The raw token to use in the Authorization header.
 */
export const seedUserToken = async function seedUserToken(
  userId: string,
  opts?: Readonly<SeedTokenOptions>,
): Promise<string> {
  return runTestEffect(insertSeedToken(null, userId, opts).pipe(Effect.provide(BrowserCrypto.layer)))
}

export const seedProject = async function seedProject(
  workspaceId: string,
  key = 'PROJ',
): Promise<{ id: FixtureId; key: string }> {
  const id = crypto.randomUUID()
  const now = currentEpochSeconds()
  await env.DB.prepare(
    'INSERT INTO projects (id, workspace_id, name, key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(id, workspaceId, 'Test Project', key, now, now)
    .run()
  return { id, key }
}

/**
 * PROJ-311: grant a user access to a project by putting them in a fresh group that
 * holds a (project, role) grant. Mirrors what an admin does through the groups UI;
 * used to give non-admin fixtures visibility now that access is default-deny.
 *
 * @param {string} workspaceId - The ID of the workspace for the new group.
 * @param {string} userId - The ID of the group member.
 * @param {string} projectId - The ID of the project that the group can access.
 * @param {string} role - The project role for the group. The default is `member`.
 * @returns {Promise<{ groupId: string }>} The ID of the new group in the `groupId` field.
 */
export const seedGroupGrant = async function seedGroupGrant(
  workspaceId: string,
  userId: string,
  projectId: string,
  role = 'member',
): Promise<{ groupId: string }> {
  return runTestEffect(
    Effect.gen(function* () {
      const service = yield* Crypto.Crypto
      const now = currentEpochSeconds()
      const groupId = yield* service.randomUUIDv4()
      yield* Effect.promise(async () =>
        env.DB.prepare(
          'INSERT INTO user_groups (id, workspace_id, name, description, created_at) VALUES (?, ?, ?, NULL, ?)',
        )
          .bind(groupId, workspaceId, `grp-${groupId.slice(UUID_PREFIX_START, UUID_PREFIX_LENGTH)}`, now)
          .run(),
      )
      yield* Effect.promise(async () =>
        env.DB.prepare('INSERT INTO user_group_members (group_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)')
          .bind(groupId, userId, userId, now)
          .run(),
      )
      yield* Effect.promise(async () =>
        env.DB.prepare('INSERT INTO group_project_grants (group_id, project_id, role) VALUES (?, ?, ?)')
          .bind(groupId, projectId, role)
          .run(),
      )
      return { groupId }
    }).pipe(Effect.provide(BrowserCrypto.layer)),
  )
}

/**
 * Returns headers needed for every authenticated request
 *
 * @param {string} token - The raw token for the Authorization header.
 * @param {string} slug - The workspace slug for the X-Workspace-Slug header.
 * @returns {{ Authorization: string; 'X-Workspace-Slug': string; 'Content-Type': string }} The headers for an authenticated JSON request.
 */
export const authHeaders = function authHeaders(
  token: string,
  slug: string,
): { Authorization: string; 'X-Workspace-Slug': string; 'Content-Type': string } {
  return {
    Authorization: `Bearer ${token}`,
    'X-Workspace-Slug': slug,
    'Content-Type': 'application/json',
  }
}

export const seedComment = async function seedComment(
  issueId: string,
  authorId: string,
  body = 'Test comment',
  authorKind?: 'human' | 'agent',
): Promise<{ id: FixtureId; body: string }> {
  const id = crypto.randomUUID()
  const now = currentEpochSeconds()
  await env.DB.prepare(
    'INSERT INTO issue_comments (id, issue_id, author_id, body, created_at, updated_at, ' +
      'author_kind) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, issueId, authorId, body, now, now, authorKind ?? null)
    .run()
  return { id, body }
}

export const seedTaskType = async function seedTaskType(
  workspaceId: string,
  opts?: Readonly<{
    id?: string
    key?: string
    name?: string
    isDefault?: boolean
    position?: number
  }>,
): Promise<{ id: string; key: string; name: string }> {
  return runTestEffect(
    Effect.gen(function* () {
      const service = yield* Crypto.Crypto
      const id = opts?.id ?? (yield* service.randomUUIDv4())
      const key = opts?.key ?? `type-${id.slice(UUID_PREFIX_START, UUID_PREFIX_LENGTH)}`
      yield* Effect.promise(async () =>
        env.DB.prepare(
          `INSERT INTO task_types (id, workspace_id, key, name, color, icon, position, is_default)
     VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)`,
        )
          .bind(
            id,
            workspaceId,
            key,
            opts?.name ?? key,
            opts?.position ?? INITIAL_TASK_POSITION,
            opts?.isDefault === true ? SQLITE_TRUE : SQLITE_FALSE,
          )
          .run(),
      )
      return { id, key, name: opts?.name ?? key }
    }).pipe(Effect.provide(BrowserCrypto.layer)),
  )
}

export const seedTaskStatus = async function seedTaskStatus(
  workspaceId: string,
  opts?: Readonly<{
    key?: string
    name?: string
    category?: string
    isDefault?: boolean
    position?: number
    isReviewStep?: boolean
  }>,
): Promise<{ id: FixtureId; key: string; name: string }> {
  const id = crypto.randomUUID()
  const key = opts?.key ?? `status-${id.slice(UUID_PREFIX_START, UUID_PREFIX_LENGTH)}`
  await env.DB.prepare(
    `INSERT INTO task_statuses (id, workspace_id, key, name, category, color, position, is_default, is_review_step)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
  )
    .bind(
      id,
      workspaceId,
      key,
      opts?.name ?? key,
      opts?.category ?? 'todo',
      opts?.position ?? INITIAL_TASK_POSITION,
      opts?.isDefault === true ? SQLITE_TRUE : SQLITE_FALSE,
      opts?.isReviewStep === true ? SQLITE_TRUE : SQLITE_FALSE,
    )
    .run()
  return { id, key, name: opts?.name ?? key }
}

export const seedIssue = async function seedIssue(
  workspaceId: string,
  projectId: string,
  createdById: string,
  opts?: Readonly<{
    title?: string
    status?: string
    statusId?: string
    priority?: string
    assigneeId?: string
    parentId?: string
    typeId?: string
    createdAt?: number
  }>,
): Promise<{ id: FixtureId; number: number; createdAt: number }> {
  const id = crypto.randomUUID()
  const now = opts?.createdAt ?? currentEpochSeconds()
  await env.DB.prepare(
    `INSERT INTO issues (id, workspace_id, project_id, number, title, body, status, status_id, priority,
       assignee_id, labels, parent_id, type_id, created_by_id, created_at, updated_at)
     SELECT ?, ?, ?, COALESCE(MAX(number), 0) + 1, ?, '', ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?
     FROM issues WHERE project_id = ?`,
  )
    .bind(
      id,
      workspaceId,
      projectId,
      opts?.title ?? 'Seeded issue',
      opts?.status ?? 'backlog',
      opts?.statusId ?? null,
      opts?.priority ?? 'none',
      opts?.assigneeId ?? null,
      opts?.parentId ?? null,
      opts?.typeId ?? null,
      createdById,
      now,
      now,
      projectId,
    )
    .run()
  await env.DB.prepare(
    `UPDATE issues SET status_category = COALESCE((SELECT category FROM task_statuses WHERE id = ?), '') WHERE id = ?`,
  )
    .bind(opts?.statusId ?? null, id)
    .run()
  const row = await env.DB.prepare('SELECT number FROM issues WHERE id = ?').bind(id).first<{ number: number }>()
  return { id, number: Option.getOrThrow(Option.fromNullishOr(row)).number, createdAt: now }
}

export const seedCustomFieldDef = async function seedCustomFieldDef(
  workspaceId: string,
  opts: Readonly<{
    key: string
    label?: string
    type?: string
    options?: string[]
    projectId?: string | null
  }>,
): Promise<{ id: FixtureId; key: string }> {
  const id = crypto.randomUUID()
  const now = currentEpochSeconds()
  await env.DB.prepare(
    `INSERT INTO custom_field_definitions (id, workspace_id, project_id, key, label, type, options, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      workspaceId,
      opts.projectId ?? null,
      opts.key,
      opts.label ?? opts.key,
      opts.type ?? 'text',
      opts.options ? JSON.stringify(opts.options) : null,
      now,
    )
    .run()
  return { id, key: opts.key }
}

export const seedCustomFieldValue = async function seedCustomFieldValue(
  issueId: string,
  fieldId: string,
  value: string,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO custom_field_values (issue_id, field_id, value) VALUES (?, ?, ?)
     ON CONFLICT(issue_id, field_id) DO UPDATE SET value = excluded.value`,
  )
    .bind(issueId, fieldId, value)
    .run()
}

/**
 * Seed an agent (or human) session plus an active issue lease directly, bypassing the
 * claim flow. `live: true` (default) means an active session heartbeating within the
 * TTL (a live lease); `live: false` means an ended session with a stale heartbeat (the
 * issue was agent-worked but no lease is currently live).
 *
 * @param {string} workspaceId - The ID of the workspace for the session and lease.
 * @param {string} issueId - The ID of the issue for the lease.
 * @param {Readonly<{ kind?: 'agent' | 'human'; live?: boolean; name?: string }>} opts - The session kind, session name, and lease state.
 * @returns {Promise<{ agentSessionId: string; leaseId: string }>} The IDs of the session and lease.
 */
export const seedAgentLease = async function seedAgentLease(
  workspaceId: string,
  issueId: string,
  opts?: Readonly<{ kind?: 'agent' | 'human'; live?: boolean; name?: string }>,
): Promise<{ agentSessionId: string; leaseId: string }> {
  return runTestEffect(
    Effect.gen(function* () {
      const service = yield* Crypto.Crypto
      const now = currentEpochSeconds()
      const live = opts?.live ?? true
      const agentSessionId = yield* service.randomUUIDv4()
      yield* Effect.promise(async () =>
        env.DB.prepare(
          `INSERT INTO agent_sessions
       (id, workspace_id, issue_id, token_id, name, kind, status, started_at, last_heartbeat_at, ended_at)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            agentSessionId,
            workspaceId,
            issueId,
            opts?.name ?? 'seed-agent',
            opts?.kind ?? 'agent',
            live ? 'active' : 'ended',
            now,
            live ? now : now - ENDED_AGENT_HEARTBEAT_OFFSET_SECONDS,
            live ? null : now,
          )
          .run(),
      )
      const leaseId = yield* service.randomUUIDv4()
      yield* Effect.promise(async () =>
        env.DB.prepare(
          `INSERT INTO issue_leases (id, workspace_id, issue_id, agent_session_id, claimed_at, released_at, release_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(leaseId, workspaceId, issueId, agentSessionId, now, live ? null : now, live ? null : 'agent_ended')
          .run(),
      )
      return { agentSessionId, leaseId }
    }).pipe(Effect.provide(BrowserCrypto.layer)),
  )
}

/**
 * Seed a complete workspace + user + member + token in one call
 *
 * @param {Readonly<{ slug?: string; email?: string; role?: string }>} opts - The workspace slug, user email address, and workspace role.
 * @returns {Promise<{ workspace: Awaited<ReturnType<typeof seedWorkspace>>; user: Awaited<ReturnType<typeof seedUser>>; token: string }>} The workspace, the user, and the raw token.
 */
export const seedFixture = async function seedFixture(
  opts?: Readonly<{ slug?: string; email?: string; role?: string }>,
): Promise<{
  workspace: Awaited<ReturnType<typeof seedWorkspace>>
  user: Awaited<ReturnType<typeof seedUser>>
  token: string
}> {
  return runTestEffect(
    Effect.gen(function* () {
      const service = yield* Crypto.Crypto
      const slug = opts?.slug ?? `ws-${(yield* service.randomUUIDv4()).slice(UUID_PREFIX_START, UUID_PREFIX_LENGTH)}`
      const workspace = yield* Effect.promise(async () => seedWorkspace(slug))
      const email =
        opts?.email ?? `u-${(yield* service.randomUUIDv4()).slice(UUID_PREFIX_START, UUID_PREFIX_LENGTH)}@example.com`
      const user = yield* Effect.promise(async () => seedUser(email))
      yield* Effect.promise(async () => seedMember(workspace.id, user.id, opts?.role ?? 'member'))
      const token = yield* insertSeedToken(workspace.id, user.id)
      return { workspace, user, token }
    }).pipe(Effect.provide(BrowserCrypto.layer)),
  )
}

export const createFixtureServiceContext = (
  identity: Pick<ServiceCtx, 'workspaceId' | 'userId' | 'role'>,
): ServiceCtx => ({
  db: env.DB,
  kv: env.KV,
  r2: env.R2,
  ...identity,
})

/**
 * Seed a workspace fixture plus a project in it — the common `beforeEach` shape across API tests.
 *
 * @param {Readonly<{ role?: string }>} opts - The workspace role for the user. The default role is `member`.
 * @returns {Promise<{ token: string; slug: string; workspaceId: string; userId: string; projectId: string }>} The raw token, workspace slug, and IDs for the workspace, user, and project.
 */
export const seedProjectFixture = async function seedProjectFixture(
  opts?: Readonly<{ role?: string }>,
): Promise<{ token: string; slug: string; workspaceId: FixtureId; userId: FixtureId; projectId: FixtureId }> {
  const fixture = await seedFixture({ role: opts?.role })
  const project = await seedProject(fixture.workspace.id)
  /*
   * PROJ-311: access is default-deny, so a non-admin fixture would otherwise see
   * nothing. Grant the fixture user their workspace role on the project so the
   * pre-existing (pre-groups) behaviour is preserved for all these tests.
   */
  const role = opts?.role ?? 'member'
  if (role === 'member' || role === 'viewer') {
    await seedGroupGrant(fixture.workspace.id, fixture.user.id, project.id, role)
  }
  return {
    token: fixture.token,
    slug: fixture.workspace.slug,
    workspaceId: fixture.workspace.id,
    userId: fixture.user.id,
    projectId: project.id,
  }
}

/**
 * Seed a project fixture plus an issue in it.
 *
 * @param {Readonly<{ role?: string; issueTitle?: string }>} opts - The workspace role and issue title.
 * @returns {Promise<Awaited<ReturnType<typeof seedProjectFixture>> & { issueId: string }>} The project fixture with the issue ID.
 */
export const seedIssueFixture = async function seedIssueFixture(
  opts?: Readonly<{ role?: string; issueTitle?: string }>,
): Promise<{
  token: string
  slug: string
  workspaceId: FixtureId
  userId: FixtureId
  projectId: FixtureId
  issueId: FixtureId
}> {
  const base = await seedProjectFixture({ role: opts?.role })
  const issue = await seedIssue(base.workspaceId, base.projectId, base.userId, {
    title: opts?.issueTitle ?? 'Test Issue',
  })
  return { ...base, issueId: issue.id }
}

/**
 * Seed a single workspace with owner, member, and viewer principals — each with their own token.
 * Used by authorization tests that need to assert role-based 403s within the same workspace.
 *
 * Scaffolding note: when scopes are enforced at the middleware level, extend each seedToken call
 * here (or in individual tests) with the opts.scopes parameter to exercise restricted-scope paths.
 *
 * @returns {Promise<{ workspace: Awaited<ReturnType<typeof seedWorkspace>> } & Record<'owner' | 'member' | 'viewer', { user: Awaited<ReturnType<typeof seedUser>>; token: string }>>} The workspace and the user and raw token for each role.
 */
export const seedWorkspaceRoles = async function seedWorkspaceRoles(): Promise<{
  workspace: Awaited<ReturnType<typeof seedWorkspace>>
  owner: Types.Simplify<SeededPrincipal>
  member: Types.Simplify<SeededPrincipal>
  viewer: Types.Simplify<SeededPrincipal>
}> {
  return runTestEffect(
    Effect.gen(function* () {
      const service = yield* Crypto.Crypto
      const slug = `ws-${(yield* service.randomUUIDv4()).slice(UUID_PREFIX_START, UUID_PREFIX_LENGTH)}`
      const workspace = yield* Effect.promise(async () => seedWorkspace(slug))
      const seedPrincipal = Effect.fn('seedPrincipal')(function* (role: 'owner' | 'member' | 'viewer') {
        const email = `${role}-${(yield* service.randomUUIDv4()).slice(UUID_PREFIX_START, UUID_PREFIX_LENGTH)}@example.com`
        const user = yield* Effect.promise(async () => seedUser(email))
        yield* Effect.promise(async () => seedMember(workspace.id, user.id, role))
        const token = yield* insertSeedToken(workspace.id, user.id)
        return { user, token }
      })
      return {
        workspace,
        owner: yield* seedPrincipal('owner'),
        member: yield* seedPrincipal('member'),
        viewer: yield* seedPrincipal('viewer'),
      }
    }).pipe(Effect.provide(BrowserCrypto.layer)),
  )
}

/*
 * PROJ-893: a failed tools/call is a *result* with `isError: true`, whose single text
 * content item is `{"error": {code, message, fields?, hint?, details?}}` — not a JSON-RPC
 * `error`. JSON-RPC errors remain only for protocol faults (parse error, invalid request,
 * method not found, unknown tool) and unexpected internal failures.
 */
export interface ToolErrorBody {
  code: 'not_found' | 'forbidden' | 'conflict' | 'validation' | 'payload_too_large' | 'rate_limited'
  message: string
  fields?: Record<string, string[]>
  hint?: string
  details?: Record<string, unknown>
}

/**
 * The `{error}` body of a failed tools/call, given the parsed JSON-RPC response, or
 * `undefined` when the call succeeded or failed as a JSON-RPC protocol error (check
 * `.error` on the response for that).
 *
 * @param {unknown} response - The parsed JSON-RPC response.
 * @returns {ToolErrorBody | undefined} The tool error or `undefined` if the response has no tool error text.
 */
export const toolError = function toolError(response: unknown): ToolErrorBody | undefined {
  if (!Predicate.hasProperty(response, 'result')) {
    return undefined
  }
  const result = response.result as { isError?: boolean; content?: { type: string; text: string }[] } | undefined
  if (result?.isError !== true) {
    return undefined
  }
  const text = result.content?.[0]?.text
  if (!Predicate.isString(text)) {
    return undefined
  }
  return (JSON.parse(text) as { error: ToolErrorBody }).error
}
