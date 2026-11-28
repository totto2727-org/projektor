import { and, eq } from 'drizzle-orm'
import { Iterable, Predicate, Effect, Struct } from 'effect'
import { flattenError } from 'zod'

import { BYTES_PER_MEBIBYTE } from '#contracts/file-limits.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { IdSchema } from '#contracts/inputs/common.ts'
import {
  CreateTokenSchema,
  CreateWorkspaceSchema,
  InviteMemberSchema,
  UpdateRoleSchema,
  UpdateWorkspaceBrandSchema,
  UpdateWorkspaceSchema,
} from '#contracts/inputs/workspaces.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { SECONDS_PER_DAY, currentEpochSeconds } from '#contracts/time.ts'
import type { WorkspaceBrand } from '#db'
import { drizzle, schema } from '#db'
import * as data from '#services'
import { issueWorkspaceToken } from '#services/workspace-token.ts'
import { buildMcpAddCommand } from '#types'

import { buildDefaultCustomFieldStatements } from './custom-fields.ts'
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
  ValidationError,
  validationIssues,
} from './errors.ts'
import { deleteR2Keys } from './r2-delete.ts'
import { prepareQuery } from './sql.ts'
import { buildDefaultTaskStatusStatements } from './task-statuses.ts'
import { buildDefaultTaskTypeStatements } from './task-types.ts'
import type { ServiceCtx } from './types.ts'
import { buildDefaultWikiTemplateStatements } from './wiki.ts'

export const listWorkspaces = async function listWorkspaces(
  db: D1Database,
  userId: string,
): Promise<data.WorkspaceMembership[]> {
  // oxlint-disable-next-line rules/no-effect-runtime-run -- The workspace list command returns this user's memberships to its Promise caller.
  return Effect.runPromise(data.listWorkspaces(db, userId))
}

interface WorkspaceIdentity {
  id: string
  name: string
  slug: string
}

interface CreatedWorkspace extends WorkspaceIdentity {
  id: ReturnType<typeof crypto.randomUUID>
}

interface WorkspaceWithMembers extends WorkspaceIdentity {
  members: data.WorkspaceMember[]
  currentUserRole: ServiceCtx['role']
}

export const createWorkspace = async function createWorkspace(
  db: D1Database,
  userId: string,
  input: unknown,
): Promise<CreatedWorkspace> {
  const parsed = CreateWorkspaceSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { name, slug } = parsed.data

  const orm = drizzle(db, { schema })
  const existing = await orm
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, slug))
    .get()
  if (existing) {
    throw new ConflictError('Slug already taken')
  }

  const id = crypto.randomUUID()
  const now = currentEpochSeconds()
  await db.batch([
    prepareQuery(db, orm.insert(schema.workspaces).values({ createdAt: now, id, name, slug }).toSQL()),
    prepareQuery(
      db,
      orm.insert(schema.workspaceMembers).values({ joinedAt: now, role: 'owner', userId, workspaceId: id }).toSQL(),
    ),
    ...buildDefaultTaskTypeStatements(db, id),
    ...buildDefaultTaskStatusStatements(db, id),
    ...buildDefaultCustomFieldStatements(db, id),
    ...buildDefaultWikiTemplateStatements(db, id, userId),
  ])

  return { id, name, slug }
}

export const getWorkspaceWithMembers = async function getWorkspaceWithMembers(
  ctx: ServiceCtx,
  workspace: Readonly<WorkspaceIdentity>,
): Promise<WorkspaceWithMembers> {
  // oxlint-disable-next-line rules/no-effect-runtime-run -- The workspace details command needs the member rows to assemble its response.
  const members = await Effect.runPromise(data.listWorkspaceMembers(ctx.db, ctx.workspaceId))
  return {
    ...workspace,
    ...fieldsInOrder([
      ['members', members],
      ['currentUserRole', ctx.role],
    ]),
  }
}

export const updateWorkspace = async function updateWorkspace(
  ctx: ServiceCtx,
  input: unknown,
): Promise<{ ok: boolean }> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    throw new ForbiddenError()
  }
  const parsed = UpdateWorkspaceSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const orm = drizzle(ctx.db, { schema })
  await orm.update(schema.workspaces).set({ name: parsed.data.name }).where(eq(schema.workspaces.id, ctx.workspaceId))
  return { ok: true }
}

export const inviteMember = async function inviteMember(ctx: ServiceCtx, input: unknown): Promise<{ ok: boolean }> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    throw new ForbiddenError()
  }
  const parsed = InviteMemberSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { email, role: newRole } = parsed.data
  const now = currentEpochSeconds()

  const orm = drizzle(ctx.db, { schema })
  const user = await orm.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email)).get()
  const userId = user ? user.id : crypto.randomUUID()
  if (!user) {
    await orm.insert(schema.users).values({ id: userId, email, name: email.split('@')[0], createdAt: now })
  }

  const existing = await orm
    .select({ workspaceId: schema.workspaceMembers.workspaceId })
    .from(schema.workspaceMembers)
    .where(and(eq(schema.workspaceMembers.workspaceId, ctx.workspaceId), eq(schema.workspaceMembers.userId, userId)))
    .get()
  if (existing) {
    throw new ConflictError('Already a member')
  }

  await orm
    .insert(schema.workspaceMembers)
    .values({ workspaceId: ctx.workspaceId, userId, role: newRole, joinedAt: now })
  /*
   * PROJ-436: re-inviting a previously-removed user clears their removal tombstone, so
   * provisioning can re-add them again if config (ADMIN_EMAILS etc) says it should.
   */
  await orm
    .delete(schema.provisioningRemovals)
    .where(
      and(eq(schema.provisioningRemovals.workspaceId, ctx.workspaceId), eq(schema.provisioningRemovals.userId, userId)),
    )
  return { ok: true }
}

export const removeMember = async function removeMember(
  ctx: ServiceCtx,
  targetUserId: string,
): Promise<{ ok: boolean }> {
  const idCheck = IdSchema.safeParse(targetUserId)
  if (!idCheck.success) {
    throw new ValidationError(validationIssues(flattenError(idCheck.error).formErrors, {}))
  }
  if (ctx.role !== 'owner') {
    throw new ForbiddenError()
  }
  if (ctx.userId === targetUserId) {
    throw new ValidationError(validationIssues(['Cannot remove yourself as owner'], {}))
  }
  const orm = drizzle(ctx.db, { schema })
  await orm
    .delete(schema.workspaceMembers)
    .where(
      and(eq(schema.workspaceMembers.workspaceId, ctx.workspaceId), eq(schema.workspaceMembers.userId, targetUserId)),
    )
  /*
   * PROJ-436: tombstone the removal so ensureUserProvisioned (ADMIN_EMAILS / AUTO_JOIN_ROLE /
   * WORKSPACE_DOMAIN_MAP) doesn't silently re-add this user once their provisioning cache
   * expires. Cleared by inviteMember above.
   */
  await orm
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
    })
  return { ok: true }
}

export const updateMemberRole = async function updateMemberRole(
  ctx: ServiceCtx,
  targetUserId: string,
  input: unknown,
): Promise<{ ok: boolean }> {
  if (ctx.role !== 'owner') {
    throw new ForbiddenError()
  }
  const parsed = UpdateRoleSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const orm = drizzle(ctx.db, { schema })
  await orm
    .update(schema.workspaceMembers)
    .set({ role: parsed.data.role })
    .where(
      and(eq(schema.workspaceMembers.workspaceId, ctx.workspaceId), eq(schema.workspaceMembers.userId, targetUserId)),
    )
  return { ok: true }
}

interface CreatedWorkspaceToken {
  id: ReturnType<typeof crypto.randomUUID>
  token: string
  name: string
  scopes: ReturnType<typeof CreateTokenSchema.parse>['scopes']
  expiresAt: number | null
}

export const createToken = async function createToken(ctx: ServiceCtx, input: unknown): Promise<CreatedWorkspaceToken> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    throw new ForbiddenError()
  }
  const parsed = CreateTokenSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { name, scopes, expiresInDays } = parsed.data

  const { token, hash } = await issueWorkspaceToken()

  const id = crypto.randomUUID()
  const now = currentEpochSeconds()
  const expiresAt = Predicate.isNotNullish(expiresInDays) ? now + expiresInDays * SECONDS_PER_DAY : undefined

  const orm = drizzle(ctx.db, { schema })
  await orm.insert(schema.apiTokens).values(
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
  )

  // oxlint-disable-next-line unicorn/no-null -- Nonexpiring tokens include expiresAt as null in the creation response.
  return { id, token, name, scopes, expiresAt: expiresAt ?? null }
}

export const listTokens = async function listTokens(ctx: ServiceCtx): Promise<data.WorkspaceTokenMetadata[]> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    throw new ForbiddenError()
  }
  // oxlint-disable-next-line rules/no-effect-runtime-run -- The token command returns token metadata only after its admin check.
  return Effect.runPromise(data.listWorkspaceTokenMetadata(ctx.db, ctx.workspaceId))
}

export const revokeToken = async function revokeToken(ctx: ServiceCtx, tokenId: string): Promise<{ ok: boolean }> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    throw new ForbiddenError()
  }
  /*
   * PROJ-923: agent_sessions.token_id is ON DELETE SET NULL, which D1 doesn't
   * guarantee (PROJ-407) — null it explicitly in the same batch.
   */
  await ctx.db.batch([
    ctx.db
      .prepare(
        `UPDATE agent_sessions SET token_id = NULL WHERE token_id IN (
				   SELECT id FROM api_tokens WHERE id = ? AND workspace_id = ?)`,
      )
      .bind(tokenId, ctx.workspaceId),
    ctx.db.prepare('DELETE FROM api_tokens WHERE id = ? AND workspace_id = ?').bind(tokenId, ctx.workspaceId),
  ])
  return { ok: true }
}

// PROJ-923: ?1 = workspace id. Children before parents.
const WS_PAGES = 'SELECT id FROM wiki_pages WHERE workspace_id = ?1'
const WS_GROUPS = 'SELECT id FROM user_groups WHERE workspace_id = ?1'
const WORKSPACE_CLEANUP_SQL: Readonly<string[]> = [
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

const readBrand = async function readBrand(db: D1Database, workspaceId: string): Promise<WorkspaceBrand> {
  // oxlint-disable-next-line rules/no-effect-runtime-run -- Promise-based brand and logo operations need the stored workspace brand before their conditional writes or reads.
  return Effect.runPromise(data.readWorkspaceBrand(db, workspaceId))
}

const deleteWorkspaceData = async function deleteWorkspaceData(ctx: ServiceCtx, brand: WorkspaceBrand): Promise<void> {
  const queryResult = await ctx.db
    .prepare("SELECT r2_key AS k FROM attachments WHERE workspace_id = ?1 AND kind = 'file' AND r2_key IS NOT NULL")
    .bind(ctx.workspaceId)
    .all<{ k: string }>()
  const r2Keys = queryResult.results.map((result) => result.k)
  await ctx.db.batch(WORKSPACE_CLEANUP_SQL.map((sql) => ctx.db.prepare(sql).bind(ctx.workspaceId)))
  await deleteR2Keys(ctx.r2, r2Keys, (error) => {
    hostDiagnostics.error('deleteWorkspace: R2 cleanup failed', { err: String(error) })
  })
  const logoKey = brand.logoR2Key ?? ''
  if (Predicate.isTruthy(logoKey)) {
    try {
      await ctx.r2.delete(logoKey)
    } catch {
      // Workspace deletion has committed. A failed logo cleanup cannot roll it back.
    }
  }
}

export const deleteWorkspace = async function deleteWorkspace(
  ctx: ServiceCtx,
  pathSlug: string,
  defaultWorkspaceSlug: string,
): Promise<{ ok: true }> {
  if (ctx.role !== 'owner') {
    throw new ForbiddenError('Only workspace owners can delete a workspace')
  }

  const orm = drizzle(ctx.db, { schema })
  const ws = await orm
    .select({ slug: schema.workspaces.slug })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, ctx.workspaceId))
    .get()

  if (!ws) {
    throw new NotFoundError('Workspace not found')
  }

  /*
   * PROJ-437: ctx.workspaceId is resolved from the X-Workspace-Slug header (or Host
   * subdomain), not the URL's :slug — without this check a caller whose header names
   * workspace A but whose URL names workspace B would silently delete A instead of B.
   */
  if (ws.slug !== pathSlug) {
    throw new NotFoundError('Workspace not found')
  }

  if (ws.slug === defaultWorkspaceSlug) {
    throw new ValidationError(validationIssues(['Cannot delete the default workspace'], {}))
  }

  const projectCount = await orm.$count(schema.projects, eq(schema.projects.workspaceId, ctx.workspaceId))

  if (projectCount > 0) {
    throw new ConflictError('Delete all projects before deleting the workspace')
  }

  const brand = await readBrand(ctx.db, ctx.workspaceId)
  /*
   * PROJ-923: every table hanging off the workspace is cleaned up explicitly — D1
   * doesn't guarantee the FK cascades (PROJ-407), and FTS mirrors / R2 objects have no
   * FK at all. Projects are already gone (checked above), so this is workspace-level
   * data only. Set-based, constant statement count, one atomic batch; R2 after commit.
   */
  await deleteWorkspaceData(ctx, brand)
  return { ok: true }
}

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
  const mcpUrl = `${origin}/mcp/${workspace.id}`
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

export interface WorkspaceBrandDto {
  displayName: string | null
  accent: string | null
  onAccent: string | null
  fontFamily: string | null
  fontUrl: string | null
  logoUrl: string | null
}

const requireBrandWrite = function requireBrandWrite(ctx: ServiceCtx): void {
  if (ctx.role !== 'owner' && ctx.role !== 'admin') {
    throw new ForbiddenError()
  }
}

const writeBrand = async function writeBrand(ctx: ServiceCtx, brand: WorkspaceBrand): Promise<void> {
  const orm = drizzle(ctx.db, { schema })
  await orm.update(schema.workspaces).set({ brand }).where(eq(schema.workspaces.id, ctx.workspaceId))
}

const toBrandDto = function toBrandDto(brand: WorkspaceBrand, workspaceSlug: string): WorkspaceBrandDto {
  return fieldsInOrder([
    // oxlint-disable-next-line unicorn/no-null -- The workspace brand response includes unset properties as null.
    ['displayName', brand.displayName ?? null],
    // oxlint-disable-next-line unicorn/no-null -- The workspace brand response includes unset properties as null.
    ['accent', brand.accent ?? null],
    // oxlint-disable-next-line unicorn/no-null -- The workspace brand response includes unset properties as null.
    ['onAccent', brand.onAccent ?? null],
    // oxlint-disable-next-line unicorn/no-null -- The workspace brand response includes unset properties as null.
    ['fontFamily', brand.fontFamily ?? null],
    // oxlint-disable-next-line unicorn/no-null -- The workspace brand response includes unset properties as null.
    ['fontUrl', brand.fontUrl ?? null],
    // oxlint-disable-next-line unicorn/no-null -- The workspace brand response includes unset properties as null.
    ['logoUrl', Predicate.isTruthy(brand.logoR2Key) ? `/api/workspaces/${workspaceSlug}/brand/logo` : null],
  ])
}

export const getWorkspaceBrand = async function getWorkspaceBrand(
  ctx: ServiceCtx,
  workspaceSlug: string,
): Promise<WorkspaceBrandDto> {
  return toBrandDto(await readBrand(ctx.db, ctx.workspaceId), workspaceSlug)
}

export const getWorkspaceBrandForShare = async function getWorkspaceBrandForShare(
  db: D1Database,
  workspaceId: string,
  workspaceSlug: string,
): Promise<WorkspaceBrandDto> {
  return toBrandDto(await readBrand(db, workspaceId), workspaceSlug)
}

export const getWorkspaceBrandLogoR2Key = async function getWorkspaceBrandLogoR2Key(
  db: D1Database,
  workspaceId: string,
): Promise<string | undefined> {
  const workspaceBrand = await readBrand(db, workspaceId)
  return workspaceBrand.logoR2Key ?? undefined
}

const BRAND_FIELDS = ['displayName', 'accent', 'onAccent', 'fontFamily', 'fontUrl'] as const

export const updateWorkspaceBrand = async function updateWorkspaceBrand(
  ctx: ServiceCtx,
  workspaceSlug: string,
  input: unknown,
): Promise<WorkspaceBrandDto> {
  requireBrandWrite(ctx)
  const parsed = UpdateWorkspaceBrandSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }

  const current = await readBrand(ctx.db, ctx.workspaceId)
  const cleared = BRAND_FIELDS.filter((key) => key in parsed.data && Predicate.isNullish(parsed.data[key]))
  const next: WorkspaceBrand = Struct.omit(current, cleared)
  Iterable.forEach(BRAND_FIELDS, (key) => {
    const value = parsed.data[key]
    if (Predicate.isNotNullish(value)) {
      next[key] = value
    }
  })

  await writeBrand(ctx, next)
  return toBrandDto(next, workspaceSlug)
}

const MAX_LOGO_MEBIBYTES = 2
const MAX_LOGO_SIZE = MAX_LOGO_MEBIBYTES * BYTES_PER_MEBIBYTE
const ALLOWED_LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

export const uploadWorkspaceLogo = async function uploadWorkspaceLogo(
  ctx: ServiceCtx,
  file: Readonly<{ size: number; type: string; arrayBuffer: () => Promise<ArrayBuffer> }>,
): Promise<{ ok: true }> {
  requireBrandWrite(ctx)
  if (file.size > MAX_LOGO_SIZE) {
    throw new PayloadTooLargeError('Logo too large (max 2 MB)')
  }
  const contentType = file.type || ''
  if (!ALLOWED_LOGO_TYPES.has(contentType)) {
    throw new UnsupportedMediaTypeError('Logo must be PNG, JPEG or WebP')
  }

  const current = await readBrand(ctx.db, ctx.workspaceId)
  const r2Key = `${ctx.workspaceId}/brand-logo/${crypto.randomUUID()}`
  await ctx.r2.put(r2Key, await file.arrayBuffer(), { httpMetadata: { contentType } })

  try {
    await writeBrand(ctx, { ...current, logoR2Key: r2Key })
  } catch (caughtError) {
    await ctx.r2.delete(r2Key)
    throw caughtError
  }
  const logoKey = current.logoR2Key ?? ''
  if (Predicate.isTruthy(logoKey)) {
    try {
      await ctx.r2.delete(logoKey)
    } catch {
      // The new logo is already active. Keep it if removing the old object fails.
    }
  }

  return { ok: true }
}

export const deleteWorkspaceLogo = async function deleteWorkspaceLogo(ctx: ServiceCtx): Promise<{ ok: true }> {
  requireBrandWrite(ctx)
  const current = await readBrand(ctx.db, ctx.workspaceId)
  const logoKey = current.logoR2Key ?? ''
  if (Predicate.isTruthy(logoKey)) {
    const next = { ...current }
    delete next.logoR2Key
    await writeBrand(ctx, next)
    await ctx.r2.delete(logoKey)
  }
  return { ok: true }
}

const ownsLogoKey = function ownsLogoKey(workspaceId: string, r2Key: string): boolean {
  return r2Key.startsWith(`${workspaceId}/brand-logo/`)
}

export const getWorkspaceLogoObject = async function getWorkspaceLogoObject(
  ctx: ServiceCtx,
): Promise<R2ObjectBody | undefined> {
  const current = await readBrand(ctx.db, ctx.workspaceId)
  const logoKey = current.logoR2Key ?? ''
  if (!Predicate.isTruthy(logoKey) || !ownsLogoKey(ctx.workspaceId, logoKey)) {
    return undefined
  }
  return (await ctx.r2.get(logoKey)) ?? undefined
}
