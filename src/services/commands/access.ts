import { Array, Cause, Order, Predicate, Schema } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { ProjectRoleSchema, WorkspaceRoleSchema } from '#db/decoders.ts'
import { runD1Query } from '#db/reylo.ts'
import type { SqlPredicate } from '#db/reylo.ts'
import type { Role } from '#types'

import { ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import findIssueProjectSql from './sql/find-issue-project.sql'
import findProjectInWorkspaceSql from './sql/find-project-in-workspace.sql'
import findWorkspaceMemberIdSql from './sql/find-workspace-member-id.sql'
import listGrantedProjectIdsSql from './sql/list-granted-project-ids.sql'
import listUserProjectGrantsSql from './sql/list-user-project-grants.sql'
import listWorkspaceMembersByIdsSql from './sql/list-workspace-members-by-ids.sql'
import listWorkspaceMembersWithProjectGrantSql from './sql/list-workspace-members-with-project-grant.sql'
import listWorkspaceProjectIdsSql from './sql/list-workspace-project-ids.sql'
import type { ServiceCtx } from './types.ts'

const isProjectRole = Schema.is(ProjectRoleSchema)
const isWorkspaceRole = Schema.is(WorkspaceRoleSchema)

export const isWorkspaceAdmin = function isWorkspaceAdmin(role: Role | undefined): boolean {
  return role === 'owner' || role === 'admin'
}

const PROJECT_ROLE_RANK: Record<'viewer' | 'member' | 'admin', number> = {
  admin: 3,
  member: 2,
  viewer: 1,
}

const grantOrder = Order.mapInput(
  Order.Number,
  (grant: { role: keyof typeof PROJECT_ROLE_RANK }) => PROJECT_ROLE_RANK[grant.role],
)

export const effectiveProjectRole = async function effectiveProjectRole(
  ctx: ServiceCtx,
  projectId: string,
): Promise<Role | undefined> {
  if (isWorkspaceAdmin(ctx.role)) {
    return ctx.role
  }

  const rawRows = await runD1Query(ctx.db, listUserProjectGrantsSql, { projectId, userId: ctx.userId })
  const rows = rawRows.flatMap((row) => (isProjectRole(row.role) ? [{ role: row.role }] : []))

  if (!Array.isArrayNonEmpty(rows)) {
    return undefined
  }
  if (ctx.auth?.method === 'public') {
    return 'viewer'
  }
  return Array.max(rows, grantOrder).role
}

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

export const canWriteProject = function canWriteProject(role: Role): boolean {
  return role !== 'viewer'
}

export const requireProjectInWorkspace = async function requireProjectInWorkspace(
  ctx: ServiceCtx,
  projectId: string,
): Promise<void> {
  const project = await runD1Query(ctx.db, findProjectInWorkspaceSql, { projectId, workspaceId: ctx.workspaceId })
  if (!project) {
    throw new NotFoundError('Project not found')
  }
}

export type AccessMode = 'read' | 'edit'

export interface AssertProjectAccessOptions {
  mode: AccessMode
  notFoundMessage?: string
  projectLoadedFromWorkspaceRow?: boolean
}

export const assertProjectAccess = async function assertProjectAccess(
  ctx: ServiceCtx,
  projectId: string,
  opts: AssertProjectAccessOptions,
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
  if (opts.mode === 'edit' && !canWriteProject(role)) {
    throw new ForbiddenError('Insufficient permissions')
  }
  return role
}

export const assertIssueAccess = async function assertIssueAccess(
  ctx: ServiceCtx,
  issueId: string,
  mode: AccessMode,
): Promise<string> {
  const issue = await runD1Query(ctx.db, findIssueProjectSql, { issueId, workspaceId: ctx.workspaceId })
  if (!issue) {
    throw new NotFoundError('Issue not found')
  }
  await assertProjectAccess(ctx, issue.projectId, {
    mode,
    notFoundMessage: 'Issue not found',
    projectLoadedFromWorkspaceRow: true,
  })
  return issue.projectId
}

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

const COLUMN_EXPR = /^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?$/u

const assertColumnExpr = function assertColumnExpr(caller: string, projectColExpr: string): string {
  if (!COLUMN_EXPR.test(projectColExpr)) {
    throw new Cause.IllegalArgumentError(
      `${caller}: projectColExpr must be a column identifier, got ${JSON.stringify(projectColExpr)}`,
    )
  }
  return projectColExpr
}

export const projectGrantVisibilityPredicate = function projectGrantVisibilityPredicate(
  role: Role | undefined,
  userId: () => string,
  projectColExpr: string,
): SqlPredicate | undefined {
  const column = assertColumnExpr('projectGrantVisibilityPredicate', projectColExpr)
  if (isWorkspaceAdmin(role)) {
    return undefined
  }
  return fieldsInOrder([
    [
      'sql',
      `EXISTS (SELECT 1 FROM user_group_members ugm
			JOIN group_project_grants gpg ON gpg.group_id = ugm.group_id
			WHERE ugm.user_id = ? AND gpg.project_id = ${column})`,
    ],
    ['params', [userId()] satisfies unknown[]],
  ])
}

export const visibleProjectPredicate = function visibleProjectPredicate(
  ctx: ServiceCtx,
  projectColExpr: string,
): SqlPredicate | undefined {
  return projectGrantVisibilityPredicate(ctx.role, () => ctx.userId, projectColExpr)
}

export const visibleProjectOrWorkspacePredicate = function visibleProjectOrWorkspacePredicate(
  ctx: ServiceCtx,
  projectColExpr: string,
): SqlPredicate | undefined {
  const column = assertColumnExpr('visibleProjectOrWorkspacePredicate', projectColExpr)
  const visible = visibleProjectPredicate(ctx, column)
  return visible ? { params: visible.params, sql: `(${column} IS NULL OR ${visible.sql})` } : undefined
}

export const visibleProjectFilter = function visibleProjectFilter(
  ctx: ServiceCtx,
  projectColExpr = 'projects.id',
): SqlPredicate | undefined {
  return visibleProjectPredicate(ctx, projectColExpr)
}

export const visibleProjectSqlFragment = function visibleProjectSqlFragment(
  ctx: ServiceCtx,
  projectColExpr: string,
): SqlPredicate | undefined {
  const column = assertColumnExpr('visibleProjectSqlFragment', projectColExpr)
  return projectGrantVisibilityPredicate(ctx.role, () => ctx.userId, column)
}

export const visibleProjectIds = async function visibleProjectIds(ctx: ServiceCtx): Promise<string[]> {
  if (isWorkspaceAdmin(ctx.role)) {
    const rows = await runD1Query(ctx.db, listWorkspaceProjectIdsSql, { workspaceId: ctx.workspaceId })
    return rows.map((row) => row.id)
  }

  const rows = await runD1Query(ctx.db, listGrantedProjectIdsSql, {
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
  })
  return rows.map((row) => row.id)
}

export const requireWorkspaceMember = async function requireWorkspaceMember(
  ctx: Pick<ServiceCtx, 'db' | 'workspaceId'>,
  userId: string,
  field = 'assigneeId',
): Promise<void> {
  const member = await runD1Query(ctx.db, findWorkspaceMemberIdSql, { userId, workspaceId: ctx.workspaceId })
  if (!member) {
    throw new ValidationError(validationIssues([], { [field]: ['User is not a member of this workspace'] }))
  }
}

export const usersWithProjectReadAccess = async function usersWithProjectReadAccess(
  ctx: Pick<ServiceCtx, 'db' | 'workspaceId'>,
  projectId: string | null | undefined,
  userIds: string[],
): Promise<Set<string>> {
  if (Array.isReadonlyArrayEmpty(userIds)) {
    return new Set()
  }
  const userIdsJson = JSON.stringify(userIds)
  if (Predicate.isNullish(projectId)) {
    const members = await runD1Query(ctx.db, listWorkspaceMembersByIdsSql, {
      userIdsJson,
      workspaceId: ctx.workspaceId,
    })
    return new Set(members.map((member) => member.userId))
  }
  const members = await runD1Query(ctx.db, listWorkspaceMembersWithProjectGrantSql, {
    projectId,
    userIdsJson,
    workspaceId: ctx.workspaceId,
  })
  return new Set(
    members
      .filter((member) => (isWorkspaceRole(member.role) && isWorkspaceAdmin(member.role)) || Boolean(member.hasGrant))
      .map((member) => member.userId),
  )
}
