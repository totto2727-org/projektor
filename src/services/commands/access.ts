import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import type { Column, SQL } from 'drizzle-orm'
import { Cause, Array, Order, Predicate } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { drizzle, schema } from '#db'
import type { Role } from '#types'

import { ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import type { ServiceCtx } from './types.ts'

/*
 * PROJ-311: group-based project access.
 *
 * Authorization model: workspace owner/admin see and can do everything (they
 * bypass groups — this preserves the ADMIN_EMAILS bootstrap and makes lockout
 * impossible). Every other member is default-deny: a project is visible only if
 * one of the user's groups holds a grant on it, and the grant's role — not the
 * member's workspace role — governs what they can do inside that project.
 *
 * Visibility is computed per-request from an indexed join
 * (user_group_members ⋈ group_project_grants); there is no session state, so a
 * membership change takes effect on the user's very next request.
 */

export const isWorkspaceAdmin = function isWorkspaceAdmin(role: Role | undefined): boolean {
  return role === 'owner' || role === 'admin'
}

/*
 * Grant roles, weakest → strongest. A user in several groups with grants on the
 * same project gets the strongest.
 */
const PROJECT_ROLE_RANK: Record<'viewer' | 'member' | 'admin', number> = {
  admin: 3,
  member: 2,
  viewer: 1,
}

const grantOrder = Order.mapInput(
  Order.Number,
  (grant: { role: keyof typeof PROJECT_ROLE_RANK }) => PROJECT_ROLE_RANK[grant.role],
)

/**
 * The effective role a user has *inside* a given project.
 * - owner/admin → their workspace role (full access everywhere).
 * - otherwise   → the strongest grant across the user's groups for that project,
 *                 or `undefined` when no group grants access (default-deny).
 *
 * The caller is expected to have already confirmed the project belongs to the
 * workspace (grants only ever reference in-workspace projects, so a project id
 * match is sufficient here).
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string} projectId The project ID in the caller's workspace.
 * @returns {Promise<Role | undefined>} The effective role, or undefined when no group grants access.
 */
export const effectiveProjectRole = async function effectiveProjectRole(
  ctx: ServiceCtx,
  projectId: string,
): Promise<Role | undefined> {
  if (isWorkspaceAdmin(ctx.role)) {
    return ctx.role
  }

  const orm = drizzle(ctx.db, { schema })
  const rows = await orm
    .select({ role: schema.groupProjectGrants.role })
    .from(schema.groupProjectGrants)
    .innerJoin(schema.userGroupMembers, eq(schema.userGroupMembers.groupId, schema.groupProjectGrants.groupId))
    .where(and(eq(schema.userGroupMembers.userId, ctx.userId), eq(schema.groupProjectGrants.projectId, projectId)))

  if (!Array.isArrayNonEmpty(rows)) {
    return undefined
  }
  /*
   * PROJ-581: the anonymous PUBLIC_READ_ONLY viewer is read-only everywhere, whatever
   * role a group grant carries — publishing a project to the "Public viewers" group with
   * the grant picker's default (`member`) must never let the internet write to it.
   */
  if (ctx.auth?.method === 'public') {
    return 'viewer'
  }
  return Array.max(rows, grantOrder).role
}

/**
 * Resolve the effective project role, throwing `NotFoundError` when the user has
 * no access. Invisible projects 404 rather than 403 so their existence never
 * leaks to a member who was never granted them.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string} projectId The project ID in the caller's workspace.
 * @returns {Promise<Role>} The effective role for a visible project.
 */
export const requireProjectAccess = async function requireProjectAccess(
  ctx: ServiceCtx,
  projectId: string,
): Promise<Role> {
  const role = await effectiveProjectRole(ctx, projectId)
  if (Predicate.isNullish(role)) {
    throw new NotFoundError('Project not found')
  }
  return role
}

/**
 * True when the effective project role permits mutations (member/admin/owner, not viewer).
 *
 * @param {Role} role The effective project role.
 * @returns {boolean} Whether the role permits a project mutation.
 */
export const canWriteProject = function canWriteProject(role: Role): boolean {
  return role !== 'viewer'
}

/**
 * Confirm `projectId` belongs to `ctx.workspaceId`, throwing `NotFoundError` otherwise.
 *
 * Unlike `effectiveProjectRole`/`requireProjectAccess` (which assume the
 * project-in-workspace check already happened and only resolve the caller's role
 * within it), this IS that check. It exists for admin-bypass codepaths — such as
 * issue/wiki creation — where owner/admin short-circuit past `effectiveProjectRole`
 * entirely, so nothing else confirms the caller-supplied `projectId` actually
 * belongs to their workspace before it gets stamped onto a new row.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string} projectId The project ID in the caller's workspace.
 */
export const requireProjectInWorkspace = async function requireProjectInWorkspace(
  ctx: ServiceCtx,
  projectId: string,
): Promise<void> {
  const orm = drizzle(ctx.db, { schema })
  const project = await orm
    .select({ id: schema.projects.id })
    .from(schema.projects)
    .where(and(eq(schema.projects.id, projectId), eq(schema.projects.workspaceId, ctx.workspaceId)))
    .get()
  if (!project) {
    throw new NotFoundError('Project not found')
  }
}

/*
 * ─── PROJ-837: the central access guard ─────────────────────────────────────
 *
 * One policy for every project-scoped resource (issue, wiki page, sprint,
 * project, share link, …):
 *
 *   • no access at all  → 404 (NotFoundError). The resource's existence must not
 *     leak to someone who was never granted its project.
 *   • can see, can't write (mode "edit" with a viewer-level role) → 403
 *     (ForbiddenError). They can already see it, so 404 would only confuse.
 *   • project not in ctx.workspaceId → 404, for everyone including owner/admin
 *     (PROJ-389 — the admin bypass must never cross a tenant boundary).
 *
 * New service code should call `assertProjectAccess` (single resource) or
 * `hasProjectAccess` (a soft check that returns false instead of throwing, for
 * "unknown project → empty list" read paths), and `visibleProjectFilter` for
 * list queries. The Node API architecture tests enforce this.
 */

export type AccessMode = 'read' | 'edit'

/**
 * Throw unless the caller may `mode` the project. Returns the effective role.
 * See the policy block above for 404-vs-403.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string} projectId The project ID in the caller's workspace.
 * @param {AccessMode} mode The required permission within the project.
 * @param {AssertProjectAccessOptions} [opts] The 404 message and any prior workspace check.
 * @returns {Promise<Role>} The effective role after the access check.
 */
export const assertProjectAccess = async function assertProjectAccess(
  ctx: ServiceCtx,
  projectId: string,
  mode: AccessMode,
  opts: AssertProjectAccessOptions = {},
): Promise<Role> {
  const notFound = opts.notFoundMessage ?? 'Not found'
  if (opts.projectLoadedFromWorkspaceRow !== true) {
    try {
      await requireProjectInWorkspace(ctx, projectId)
    } catch {
      throw new NotFoundError(notFound)
    }
  }
  const role = await effectiveProjectRole(ctx, projectId)
  if (Predicate.isNullish(role)) {
    throw new NotFoundError(notFound)
  }
  if (mode === 'edit' && !canWriteProject(role)) {
    throw new ForbiddenError('Insufficient permissions')
  }
  return role
}

export const assertIssueAccess = async function assertIssueAccess(
  ctx: ServiceCtx,
  issueId: string,
  mode: AccessMode,
): Promise<string> {
  const issue = await drizzle(ctx.db, { schema })
    .select({ projectId: schema.issues.projectId })
    .from(schema.issues)
    .where(and(eq(schema.issues.id, issueId), eq(schema.issues.workspaceId, ctx.workspaceId)))
    .get()
  if (!issue) {
    throw new NotFoundError('Issue not found')
  }
  await assertProjectAccess(ctx, issue.projectId, mode, {
    notFoundMessage: 'Issue not found',
    projectLoadedFromWorkspaceRow: true,
  })
  return issue.projectId
}

export interface AssertProjectAccessOptions {
  /** Message for the 404. Default "Not found" — name the resource the caller asked for. */
  notFoundMessage?: string
  /**
   * Skip the project-in-workspace query because the caller loaded `projectId`
   * from a row it already fetched with `workspace_id = ctx.workspaceId`
   * (projects.workspace_id is immutable, so the child row's project is in the
   * same workspace). Never set this for a caller-supplied projectId.
   */
  projectLoadedFromWorkspaceRow?: boolean
}

/**
 * Soft variant of `assertProjectAccess` for read paths where "no access" means
 * "return nothing" rather than an error (search/list scoped to a project).
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string} projectId The project ID in the caller's workspace.
 * @param {AccessMode} [mode] The required permission within the project.
 * @returns {Promise<boolean>} Whether the caller has the requested access.
 */
export const hasProjectAccess = async function hasProjectAccess(
  ctx: ServiceCtx,
  projectId: string,
  mode: AccessMode = 'read',
): Promise<boolean> {
  if (isWorkspaceAdmin(ctx.role)) {
    return true
  }
  const role = await effectiveProjectRole(ctx, projectId)
  if (Predicate.isNullish(role)) {
    return false
  }
  return mode === 'read' || canWriteProject(role)
}

/**
 * Shared Drizzle grant predicate after the caller has resolved its workspace role.
 * Returns `undefined` for owner/admin without reading the lazy user ID.
 *
 * @param {Role | undefined} role The caller's role in the resolved workspace.
 * @param {() => string} userId The authenticated user ID, deferred until non-admin use.
 * @param {Column | SQL} projectColumn The outer query's project ID column or expression.
 * @returns {SQL | undefined} The visibility condition, or undefined for workspace owners and admins.
 */
export const projectGrantVisibilityPredicate = function projectGrantVisibilityPredicate(
  role: Role | undefined,
  userId: () => string,
  projectColumn: Column | SQL,
): SQL | undefined {
  if (isWorkspaceAdmin(role)) {
    return undefined
  }
  return sql`EXISTS (
		SELECT 1 FROM user_group_members ugm
		JOIN group_project_grants gpg ON gpg.group_id = ugm.group_id
		WHERE ugm.user_id = ${userId()} AND gpg.project_id = ${projectColumn}
	)`
}

/**
 * A drizzle `EXISTS(...)` predicate for a command query's project column.
 * Returns `undefined` for workspace owner/admin (they see everything).
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {Column | SQL} projectColumn The outer query's project ID column or expression.
 * @returns {SQL | undefined} A visibility condition, or undefined for workspace owners and admins.
 */
export const visibleProjectPredicate = function visibleProjectPredicate(
  ctx: ServiceCtx,
  projectColumn: Column | SQL,
): SQL | undefined {
  return projectGrantVisibilityPredicate(ctx.role, () => ctx.userId, projectColumn)
}

/**
 * A list-query filter for nullable project-scoped rows: include workspace-level rows
 * as well as project rows the caller can see. Owner/admin receives no filter.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {Column | SQL} projectColumn The outer query's nullable project ID column.
 * @returns {SQL | undefined} A visibility condition, or undefined for workspace owners and admins.
 */
export const visibleProjectOrWorkspacePredicate = function visibleProjectOrWorkspacePredicate(
  ctx: ServiceCtx,
  projectColumn: Column | SQL,
): SQL | undefined {
  const visible = visibleProjectPredicate(ctx, projectColumn)
  return visible ? or(isNull(projectColumn), visible) : undefined
}

/**
 * List-query filter: keep only rows whose project the caller can see. Returns
 * `undefined` for owner/admin (no filter). Alias of `visibleProjectPredicate`
 * under the PROJ-837 name; defaults to filtering `projects.id`.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {Column | SQL} [projectColumn] The outer query's project ID column or expression.
 * @returns {SQL | undefined} A visibility condition, or undefined for workspace owners and admins.
 */
export const visibleProjectFilter = function visibleProjectFilter(
  ctx: ServiceCtx,
  projectColumn: Column | SQL = schema.projects.id,
): SQL | undefined {
  return visibleProjectPredicate(ctx, projectColumn)
}

/**
 * The raw-SQL twin of `visibleProjectPredicate`, for services that hand-write SQL
 * (FTS search, flow metrics, cross-table aggregates). Returns a SQL fragment plus
 * its bind params, or `undefined` for owner/admin (no filter needed).
 *
 * `projectColExpr` is inlined verbatim, so it MUST be a trusted column reference
 * (e.g. `"i.project_id"`), never user input. It is validated as a bare or
 * table-qualified identifier and throws otherwise, so a future caller can't turn
 * this into an injection vector by passing something dynamic.
 */
const COLUMN_EXPR = /^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?$/u

export const visibleProjectSqlFragment = function visibleProjectSqlFragment(
  ctx: ServiceCtx,
  projectColExpr: string,
): { sql: string; params: unknown[] } | undefined {
  if (!COLUMN_EXPR.test(projectColExpr)) {
    throw new Cause.IllegalArgumentError(
      `visibleProjectSqlFragment: projectColExpr must be a column identifier, got ${JSON.stringify(projectColExpr)}`,
    )
  }
  if (isWorkspaceAdmin(ctx.role)) {
    return undefined
  }
  return fieldsInOrder([
    [
      'sql',
      `EXISTS (SELECT 1 FROM user_group_members ugm
			JOIN group_project_grants gpg ON gpg.group_id = ugm.group_id
			WHERE ugm.user_id = ? AND gpg.project_id = ${projectColExpr})`,
    ],
    ['params', [ctx.userId] satisfies unknown[]],
  ])
}

/**
 * Return every project ID visible to the caller inside their workspace.
 * - owner/admin: every project in the workspace.
 * - everyone else: the union of project grants held by the caller's groups
 *   (default-deny; scoped by workspace_id through both user_groups and projects).
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @returns {Promise<string[]>} The IDs of projects visible to the caller.
 */
export const visibleProjectIds = async function visibleProjectIds(ctx: ServiceCtx): Promise<string[]> {
  const orm = drizzle(ctx.db, { schema })

  if (isWorkspaceAdmin(ctx.role)) {
    const rows = await orm
      .select({ id: schema.projects.id })
      .from(schema.projects)
      .where(eq(schema.projects.workspaceId, ctx.workspaceId))
      .all()
    return rows.map((row) => row.id)
  }

  const rows = await orm
    .selectDistinct({ id: schema.groupProjectGrants.projectId })
    .from(schema.groupProjectGrants)
    .innerJoin(schema.userGroupMembers, eq(schema.userGroupMembers.groupId, schema.groupProjectGrants.groupId))
    .innerJoin(schema.userGroups, eq(schema.userGroups.id, schema.groupProjectGrants.groupId))
    .innerJoin(schema.projects, eq(schema.projects.id, schema.groupProjectGrants.projectId))
    .where(
      and(
        eq(schema.userGroupMembers.userId, ctx.userId),
        eq(schema.userGroups.workspaceId, ctx.workspaceId),
        eq(schema.projects.workspaceId, ctx.workspaceId),
      ),
    )
    .all()
  return rows.map((row) => row.id)
}

/**
 * PROJ-785: throw ValidationError unless `userId` is a member of `ctx.workspaceId`.
 * Call this whenever a caller-supplied user id (assignee, owner, …) is about to be
 * stamped onto a workspace-scoped row, so we never persist a dangling or
 * wrong-workspace user reference. `field` names the offending input field in the
 * thrown error so REST/MCP callers can surface it against the right form field.
 *
 * @param {Pick<ServiceCtx, 'db' | 'workspaceId'>} ctx The workspace ID and database.
 * @param {string} userId The user whose membership is required.
 * @param {string} [field] The input field to identify in the validation error.
 */
export const requireWorkspaceMember = async function requireWorkspaceMember(
  ctx: Pick<ServiceCtx, 'db' | 'workspaceId'>,
  userId: string,
  field = 'assigneeId',
): Promise<void> {
  const orm = drizzle(ctx.db, { schema })
  const member = await orm
    .select({ userId: schema.workspaceMembers.userId })
    .from(schema.workspaceMembers)
    .where(and(eq(schema.workspaceMembers.workspaceId, ctx.workspaceId), eq(schema.workspaceMembers.userId, userId)))
    .get()
  if (!member) {
    throw new ValidationError(validationIssues([], { [field]: ['User is not a member of this workspace'] }))
  }
}

/**
 * PROJ-821: of `userIds`, the ones who can currently READ content in `projectId`
 * (null or undefined for workspace-level content visible to every member). Used when the caller acts on
 * behalf of OTHER users (e.g. fanning out notifications), where the per-caller guards
 * above don't apply.
 * - Not a member of ctx.workspaceId any more → excluded.
 * - Workspace owner/admin → included (admin bypass, as for the caller).
 * - Anyone else, project-scoped → included only with a group grant on that project.
 *
 * @param {Pick<ServiceCtx, 'db' | 'workspaceId'>} ctx The workspace ID and database.
 * @param {string | null | undefined} projectId The project ID, or a missing value for workspace-level content.
 * @param {Readonly<string[]>} userIds The prospective readers.
 * @returns {Promise<Set<string>>} The IDs of current members with read access.
 */
export const usersWithProjectReadAccess = async function usersWithProjectReadAccess(
  // Only db + workspaceId are read, so unauthenticated paths (public share links,
  // PROJ-794) can call this without a caller identity.
  ctx: Pick<ServiceCtx, 'db' | 'workspaceId'>,
  projectId: string | null | undefined,
  userIds: Readonly<string[]>,
): Promise<Set<string>> {
  if (Array.isReadonlyArrayEmpty(userIds)) {
    return new Set()
  }
  const orm = drizzle(ctx.db, { schema })
  const hasAccess = Predicate.isNullish(projectId)
    ? sql`1`
    : inArray(
        schema.workspaceMembers.userId,
        orm
          .select({ userId: schema.userGroupMembers.userId })
          .from(schema.userGroupMembers)
          .innerJoin(schema.groupProjectGrants, eq(schema.groupProjectGrants.groupId, schema.userGroupMembers.groupId))
          .where(eq(schema.groupProjectGrants.projectId, projectId)),
      )
  const members = await orm
    .select({
      hasAccess: hasAccess.mapWith(Boolean),
      role: schema.workspaceMembers.role,
      userId: schema.workspaceMembers.userId,
    })
    .from(schema.workspaceMembers)
    .where(
      and(
        eq(schema.workspaceMembers.workspaceId, ctx.workspaceId),
        sql`${schema.workspaceMembers.userId} IN (SELECT value FROM json_each(${JSON.stringify(userIds)}))`,
      ),
    )
  return new Set(
    members.filter((member) => isWorkspaceAdmin(member.role) || member.hasAccess).map((member) => member.userId),
  )
}
