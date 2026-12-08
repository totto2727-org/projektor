import { and, eq } from 'drizzle-orm'
import { Effect, Predicate, identity } from 'effect'
import { SecureRandom } from 'effect/crypto'
import type { Digest } from 'effect/crypto'
import { flattenError } from 'zod'

import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { IdSchema } from '#contracts/inputs/common.ts'
import {
  CreateTokenSchema,
  CreateWorkspaceSchema,
  InviteMemberSchema,
  UpdateRoleSchema,
  UpdateWorkspaceSchema,
} from '#contracts/inputs/workspaces.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { SECONDS_PER_DAY, currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'
import * as data from '#services'
import { issueWorkspaceToken } from '#services/workspace-token.ts'
import { buildMcpAddCommand } from '#types'

import { commandUuid } from './command-uuid.ts'
import { buildDefaultCustomFieldStatements } from './custom-fields.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { deleteR2Keys } from './r2-delete.ts'
import { prepareQuery } from './sql.ts'
import { buildDefaultTaskStatusStatements } from './task-statuses.ts'
import { buildDefaultTaskTypeStatements } from './task-types.ts'
import type { ServiceCtx } from './types.ts'
import { buildDefaultWikiTemplateStatements } from './wiki.ts'
import { getWorkspaceBrandLogoR2Key } from './workspace-brand.ts'

export const listWorkspaces = Effect.fn('listWorkspaces')(function* (
  db: D1Database,
  principal: { user: { id: string }; tokenWorkspaceId?: string },
) {
  const memberships = yield* data.listWorkspaces(db, principal.user.id)
  return Predicate.isNotNullish(principal.tokenWorkspaceId)
    ? memberships.filter((workspace) => workspace.id === principal.tokenWorkspaceId)
    : memberships
})

interface WorkspaceIdentity {
  id: string
  name: string
  slug: string
}

interface WorkspaceWithMembers extends WorkspaceIdentity {
  members: (Omit<data.WorkspaceMember, 'avatarUrl'> & { avatarUrl?: string })[]
  currentUserRole: ServiceCtx['role']
}

const workspaceUuid = SecureRandom.SecureRandom.use((service) => service.uuidV4())

export const initializeWorkspace = Effect.fn('initializeWorkspace')(function* (
  db: D1Database,
  userId: string,
  input: unknown,
): Effect.fn.Return<WorkspaceIdentity, unknown, SecureRandom.SecureRandom> {
  const parsed = CreateWorkspaceSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { name, slug } = parsed.data

  const orm = drizzle(db, { schema })
  const existing = yield* Effect.promise(async () =>
    orm.select({ id: schema.workspaces.id }).from(schema.workspaces).where(eq(schema.workspaces.slug, slug)).get(),
  )
  if (existing) {
    return yield* Effect.fail(new ConflictError('Slug already taken'))
  }

  const id = yield* commandUuid
  const now = currentEpochSeconds()
  const statements = [
    prepareQuery(db, orm.insert(schema.workspaces).values({ createdAt: now, id, name, slug }).toSQL()),
    prepareQuery(
      db,
      orm.insert(schema.workspaceMembers).values({ joinedAt: now, role: 'owner', userId, workspaceId: id }).toSQL(),
    ),
    ...(yield* buildDefaultTaskTypeStatements(db, id)),
    ...(yield* buildDefaultTaskStatusStatements(db, id)),
    ...(yield* buildDefaultCustomFieldStatements(db, id)),
    ...(yield* buildDefaultWikiTemplateStatements(db, id, userId)),
  ]
  yield* Effect.promise(async () => db.batch(statements))

  return { id, name, slug }
}, Effect.uninterruptible)

export const getWorkspaceWithMembers = Effect.fn('getWorkspaceWithMembers')(function* (
  ctx: ServiceCtx,
  workspace: Readonly<WorkspaceIdentity>,
): Effect.fn.Return<WorkspaceWithMembers, unknown> {
  const members = yield* data.listWorkspaceMembers(ctx.db, ctx.workspaceId)
  return {
    ...workspace,
    ...fieldsInOrder([
      [
        'members',
        members.map(({ avatarUrl, ...row }) => {
          const member: WorkspaceWithMembers['members'][number] = row
          if (Predicate.isNotNullish(avatarUrl)) {
            member.avatarUrl = avatarUrl
          }
          return member
        }),
      ],
      ['currentUserRole', ctx.role],
    ]),
  }
})

export const updateWorkspace = Effect.fn('updateWorkspace')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }
  const parsed = UpdateWorkspaceSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const orm = drizzle(ctx.db, { schema })
  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm.update(schema.workspaces).set({ name: parsed.data.name }).where(eq(schema.workspaces.id, ctx.workspaceId)),
  })
  return { ok: true }
}, Effect.uninterruptible)

export const inviteMember = Effect.fn('inviteMember')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown, SecureRandom.SecureRandom> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }
  const parsed = InviteMemberSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { email, role: newRole } = parsed.data
  const now = currentEpochSeconds()

  const orm = drizzle(ctx.db, { schema })
  const user = yield* Effect.promise(async () =>
    orm.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email)).get(),
  )
  const userId = user ? user.id : yield* workspaceUuid
  if (!user) {
    yield* Effect.promise(async () =>
      orm.insert(schema.users).values({ id: userId, email, name: email.split('@')[0], createdAt: now }),
    )
  }

  const existing = yield* Effect.promise(async () =>
    orm
      .select({ workspaceId: schema.workspaceMembers.workspaceId })
      .from(schema.workspaceMembers)
      .where(and(eq(schema.workspaceMembers.workspaceId, ctx.workspaceId), eq(schema.workspaceMembers.userId, userId)))
      .get(),
  )
  if (existing) {
    return yield* Effect.fail(new ConflictError('Already a member'))
  }

  yield* Effect.promise(async () =>
    orm.insert(schema.workspaceMembers).values({ workspaceId: ctx.workspaceId, userId, role: newRole, joinedAt: now }),
  )
  /*
   * PROJ-436: re-inviting a previously-removed user clears their removal tombstone, so
   * provisioning can re-add them again if config (ADMIN_EMAILS etc) says it should.
   */
  yield* Effect.promise(async () =>
    orm
      .delete(schema.provisioningRemovals)
      .where(
        and(
          eq(schema.provisioningRemovals.workspaceId, ctx.workspaceId),
          eq(schema.provisioningRemovals.userId, userId),
        ),
      ),
  )
  return { ok: true }
}, Effect.uninterruptible)

export const removeMember = Effect.fn('removeMember')(function* (
  ctx: ServiceCtx,
  targetUserId: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  const idCheck = IdSchema.safeParse(targetUserId)
  if (!idCheck.success) {
    const { formErrors } = flattenError(idCheck.error)
    return yield* Effect.fail(new ValidationError(validationIssues(formErrors)))
  }
  if (ctx.role !== 'owner') {
    return yield* Effect.fail(new ForbiddenError())
  }
  if (ctx.userId === targetUserId) {
    return yield* Effect.fail(new ValidationError(validationIssues(['Cannot remove yourself as owner'])))
  }
  const orm = drizzle(ctx.db, { schema })
  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .delete(schema.workspaceMembers)
        .where(
          and(
            eq(schema.workspaceMembers.workspaceId, ctx.workspaceId),
            eq(schema.workspaceMembers.userId, targetUserId),
          ),
        ),
  })
  /*
   * PROJ-436: tombstone the removal so ensureUserProvisioned (ADMIN_EMAILS / AUTO_JOIN_ROLE /
   * WORKSPACE_DOMAIN_MAP) doesn't silently re-add this user once their provisioning cache
   * expires. Cleared by inviteMember above.
   */
  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .insert(schema.provisioningRemovals)
        .values(
          fieldsInOrder([
            ['workspaceId', ctx.workspaceId],
            ['userId', targetUserId],
            ['removedAt', currentEpochSeconds()],
          ]),
        )
        .onConflictDoUpdate({
          target: [schema.provisioningRemovals.workspaceId, schema.provisioningRemovals.userId],
          set: { removedAt: currentEpochSeconds() },
        }),
  })
  return { ok: true }
}, Effect.uninterruptible)

export const updateMemberRole = Effect.fn('updateMemberRole')(function* (
  ctx: ServiceCtx,
  targetUserId: string,
  input: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  if (ctx.role !== 'owner') {
    return yield* Effect.fail(new ForbiddenError())
  }
  const parsed = UpdateRoleSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const orm = drizzle(ctx.db, { schema })
  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .update(schema.workspaceMembers)
        .set({ role: parsed.data.role })
        .where(
          and(
            eq(schema.workspaceMembers.workspaceId, ctx.workspaceId),
            eq(schema.workspaceMembers.userId, targetUserId),
          ),
        ),
  })
  return { ok: true }
}, Effect.uninterruptible)

interface CreatedWorkspaceToken {
  id: string
  token: string
  name: string
  scopes: ReturnType<typeof CreateTokenSchema.parse>['scopes']
  expiresAt?: number
}

export const createToken = Effect.fn('createToken')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<CreatedWorkspaceToken, unknown, Digest.Digest | SecureRandom.SecureRandom> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }
  const parsed = CreateTokenSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { name, scopes, expiresInDays } = parsed.data

  const { token, hash } = yield* issueWorkspaceToken()

  const id = yield* workspaceUuid
  const now = currentEpochSeconds()
  const expiresAt = Predicate.isNotNullish(expiresInDays) ? now + expiresInDays * SECONDS_PER_DAY : undefined

  const orm = drizzle(ctx.db, { schema })
  yield* Effect.promise(async () =>
    orm.insert(schema.apiTokens).values(
      fieldsInOrder([
        ['id', id],
        ['workspaceId', ctx.workspaceId],
        ['userId', ctx.userId],
        ['name', name],
        ['tokenHash', hash],
        ['scopes', scopes],
        ['expiresAt', expiresAt],
        ['createdAt', now],
      ]),
    ),
  )

  return { id, token, name, scopes, ...(Predicate.isNullish(expiresAt) ? undefined : { expiresAt }) }
}, Effect.uninterruptible)

export const listTokens = Effect.fn('listTokens')(function* (
  ctx: ServiceCtx,
): Effect.fn.Return<data.WorkspaceTokenMetadata[], unknown> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }
  return yield* data.listWorkspaceTokenMetadata(ctx.db, ctx.workspaceId)
})

export const revokeToken = Effect.fn('revokeToken')(function* (
  ctx: ServiceCtx,
  tokenId: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }
  /*
   * PROJ-923: agent_sessions.token_id is ON DELETE SET NULL, which D1 doesn't
   * guarantee (PROJ-407) — null it explicitly in the same batch.
   */
  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      ctx.db.batch([
        ctx.db
          .prepare(
            `UPDATE agent_sessions SET token_id = NULL WHERE token_id IN (
				   SELECT id FROM api_tokens WHERE id = ? AND workspace_id = ?)`,
          )
          .bind(tokenId, ctx.workspaceId),
        ctx.db.prepare('DELETE FROM api_tokens WHERE id = ? AND workspace_id = ?').bind(tokenId, ctx.workspaceId),
      ]),
  })
  return { ok: true }
}, Effect.uninterruptible)

// PROJ-923: ?1 = workspace id. Children before parents.
const WS_PAGES = 'SELECT id FROM wiki_pages WHERE workspace_id = ?1'
const WS_GROUPS = 'SELECT id FROM user_groups WHERE workspace_id = ?1'
const WORKSPACE_CLEANUP_SQL: string[] = [
  'DELETE FROM wiki_fts WHERE workspace_id = ?1',
  'DELETE FROM issues_fts WHERE workspace_id = ?1',
  'DELETE FROM share_tokens WHERE workspace_id = ?1',
  `DELETE FROM wiki_revisions WHERE page_id IN (${WS_PAGES})`,
  'DELETE FROM wiki_draft_heads WHERE workspace_id = ?1',
  'DELETE FROM wiki_drafts WHERE workspace_id = ?1',
  'DELETE FROM wiki_watchers WHERE workspace_id = ?1',
  'DELETE FROM wiki_notifications WHERE workspace_id = ?1',
  'DELETE FROM wiki_redirects WHERE workspace_id = ?1',
  'DELETE FROM wiki_links WHERE workspace_id = ?1',
  'DELETE FROM attachments WHERE workspace_id = ?1',
  'DELETE FROM wiki_pages WHERE workspace_id = ?1',
  'DELETE FROM agent_messages WHERE workspace_id = ?1',
  'DELETE FROM claim_conflicts WHERE workspace_id = ?1',
  'DELETE FROM issue_file_claims WHERE workspace_id = ?1',
  'DELETE FROM issue_leases WHERE workspace_id = ?1',
  'DELETE FROM wip_cap_denials WHERE workspace_id = ?1',
  'DELETE FROM issue_gate_rejections WHERE workspace_id = ?1',
  'DELETE FROM issue_links WHERE workspace_id = ?1',
  'DELETE FROM agent_sessions WHERE workspace_id = ?1',
  'DELETE FROM custom_field_values WHERE field_id IN (SELECT id FROM custom_field_definitions WHERE workspace_id = ?1)',
  'DELETE FROM custom_field_definitions WHERE workspace_id = ?1',
  'DELETE FROM feedback WHERE workspace_id = ?1',
  'DELETE FROM feedback_sources WHERE workspace_id = ?1',
  'DELETE FROM sprints WHERE workspace_id = ?1',
  `DELETE FROM user_group_members WHERE group_id IN (${WS_GROUPS})`,
  `DELETE FROM group_project_grants WHERE group_id IN (${WS_GROUPS})`,
  'DELETE FROM user_groups WHERE workspace_id = ?1',
  'DELETE FROM task_statuses WHERE workspace_id = ?1',
  'DELETE FROM task_types WHERE workspace_id = ?1',
  'DELETE FROM enabled_plugins WHERE workspace_id = ?1',
  'DELETE FROM activity WHERE workspace_id = ?1',
  'DELETE FROM api_tokens WHERE workspace_id = ?1',
  'DELETE FROM provisioning_removals WHERE workspace_id = ?1',
  'DELETE FROM workspace_members WHERE workspace_id = ?1',
  'DELETE FROM workspaces WHERE id = ?1',
]

const deleteWorkspaceData = async function deleteWorkspaceData(ctx: ServiceCtx, logoKey: string): Promise<void> {
  const queryResult = await ctx.db
    .prepare("SELECT r2_key AS k FROM attachments WHERE workspace_id = ?1 AND kind = 'file' AND r2_key IS NOT NULL")
    .bind(ctx.workspaceId)
    .all<{ k: string }>()
  const r2Keys = queryResult.results.map((result) => result.k)
  await ctx.db.batch(WORKSPACE_CLEANUP_SQL.map((sql) => ctx.db.prepare(sql).bind(ctx.workspaceId)))
  await deleteR2Keys(ctx.r2, r2Keys, (error) => {
    hostDiagnostics.error('deleteWorkspace: R2 cleanup failed', { err: String(error) })
  })
  if (Predicate.isTruthy(logoKey)) {
    try {
      await ctx.r2.delete(logoKey)
    } catch {
      // Workspace deletion has committed. A failed logo cleanup cannot roll it back.
    }
  }
}

export const deleteWorkspace = Effect.fn('deleteWorkspace')(function* (
  ctx: ServiceCtx,
  pathSlug: string,
  defaultWorkspaceSlug: string,
): Effect.fn.Return<{ ok: true }, unknown> {
  if (ctx.role !== 'owner') {
    return yield* Effect.fail(new ForbiddenError('Only workspace owners can delete a workspace'))
  }

  const orm = drizzle(ctx.db, { schema })
  const ws = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .select({ slug: schema.workspaces.slug })
        .from(schema.workspaces)
        .where(eq(schema.workspaces.id, ctx.workspaceId))
        .get(),
  })

  if (!ws) {
    return yield* Effect.fail(new NotFoundError('Workspace not found'))
  }

  /*
   * PROJ-437: ctx.workspaceId is resolved from the X-Workspace-Slug header (or Host
   * subdomain), not the URL's :slug — without this check a caller whose header names
   * workspace A but whose URL names workspace B would silently delete A instead of B.
   */
  if (ws.slug !== pathSlug) {
    return yield* Effect.fail(new NotFoundError('Workspace not found'))
  }

  if (ws.slug === defaultWorkspaceSlug) {
    return yield* Effect.fail(new ValidationError(validationIssues(['Cannot delete the default workspace'])))
  }

  const projectCount = yield* Effect.tryPromise({
    catch: identity,
    try: async () => orm.$count(schema.projects, eq(schema.projects.workspaceId, ctx.workspaceId)),
  })

  if (Predicate.isTruthy(projectCount)) {
    return yield* Effect.fail(new ConflictError('Delete all projects before deleting the workspace'))
  }

  const logoKey = yield* getWorkspaceBrandLogoR2Key(ctx.db, ctx.workspaceId)
  /*
   * PROJ-923: every table hanging off the workspace is cleaned up explicitly — D1
   * doesn't guarantee the FK cascades (PROJ-407), and FTS mirrors / R2 objects have no
   * FK at all. Projects are already gone (checked above), so this is workspace-level
   * data only. Set-based, constant statement count, one atomic batch; R2 after commit.
   */
  yield* Effect.tryPromise({
    catch: identity,
    try: async () => deleteWorkspaceData(ctx, logoKey ?? ''),
  })
  return { ok: true }
})

export const workspaceMcpUrl = (origin: string, workspaceId: string): string => `${origin}/mcp/${workspaceId}`

export const getWorkspaceMcpInfo = function getWorkspaceMcpInfo(
  _ctx: ServiceCtx,
  workspace: Readonly<{ id: string; slug: string }>,
  origin: string,
): {
  mcpUrl: string
  workspaceId: string
  workspaceSlug: string
  mcpAddCommandTemplate: string
} {
  const mcpUrl = workspaceMcpUrl(origin, workspace.id)
  const mcpAddCommandTemplate = buildMcpAddCommand({
    workspaceSlug: workspace.slug,
    mcpUrl,
    token: '{{TOKEN}}',
  })
  return fieldsInOrder([
    ['mcpUrl', mcpUrl],
    ['workspaceId', workspace.id],
    ['workspaceSlug', workspace.slug],
    ['mcpAddCommandTemplate', mcpAddCommandTemplate],
  ])
}

export {
  deleteWorkspaceLogo,
  getWorkspaceBrand,
  getWorkspaceBrandForShare,
  getWorkspaceBrandLogoR2Key,
  getWorkspaceLogoObject,
  updateWorkspaceBrand,
  uploadWorkspaceLogo,
} from './workspace-brand.ts'
