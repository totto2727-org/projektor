import { Array, Cause, Effect, Order, Predicate, Schema } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { ProjectRoleSchema, WorkspaceRoleSchema } from '#db/decoders.ts'
import { d1Commands } from '#db/reylo.ts'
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

export const effectiveProjectRole = Effect.fn('effectiveProjectRole')(function* (
  ctx: ServiceCtx,
  projectId: string,
): Effect.fn.Return<Role | undefined> {
  if (isWorkspaceAdmin(ctx.role)) {
    return ctx.role
  }

  const rawRows = yield* d1Commands(ctx.db).run(listUserProjectGrantsSql, { projectId, userId: ctx.userId })
  const rows = rawRows.flatMap((row) => (isProjectRole(row.role) ? [{ role: row.role }] : []))

  if (!Array.isArrayNonEmpty(rows)) {
    return undefined
  }
  if (ctx.auth?.method === 'public') {
    return 'viewer'
  }
  return Array.max(rows, grantOrder).role
})

export const requireProjectAccess = Effect.fn('requireProjectAccess')(function* (
  ctx: ServiceCtx,
  projectId: string,
): Effect.fn.Return<Role, NotFoundError> {
  const role = yield* effectiveProjectRole(ctx, projectId)
  if (Predicate.isNullish(role)) {
    return yield* Effect.fail(new NotFoundError('Project not found'))
  }
  return role
})

export const canWriteProject = function canWriteProject(role: Role): boolean {
  return role !== 'viewer'
}

export const requireProjectInWorkspace = Effect.fn('requireProjectInWorkspace')(function* (
  ctx: ServiceCtx,
  projectId: string,
): Effect.fn.Return<void, NotFoundError> {
  const project = yield* d1Commands(ctx.db).run(findProjectInWorkspaceSql, { projectId, workspaceId: ctx.workspaceId })
  if (!project) {
    yield* Effect.fail(new NotFoundError('Project not found'))
  }
})

export type AccessMode = 'read' | 'edit'

export interface AssertProjectAccessOptions {
  mode: AccessMode
  notFoundMessage?: string
  projectLoadedFromWorkspaceRow?: boolean
}

export const assertProjectAccess = Effect.fn('assertProjectAccess')(function* (
  ctx: ServiceCtx,
  projectId: string,
  opts: AssertProjectAccessOptions,
): Effect.fn.Return<Role, NotFoundError | ForbiddenError> {
  const notFound = opts.notFoundMessage ?? 'Not found'
  if (opts.projectLoadedFromWorkspaceRow !== true) {
    yield* requireProjectInWorkspace(ctx, projectId).pipe(Effect.mapError(() => new NotFoundError(notFound)))
  }
  const role = yield* effectiveProjectRole(ctx, projectId)
  if (Predicate.isNullish(role)) {
    return yield* Effect.fail(new NotFoundError(notFound))
  }
  if (opts.mode === 'edit' && !canWriteProject(role)) {
    return yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }
  return role
})

export const assertIssueAccess = Effect.fn('assertIssueAccess')(function* (
  ctx: ServiceCtx,
  issueId: string,
  mode: AccessMode,
): Effect.fn.Return<string, NotFoundError | ForbiddenError> {
  const issue = yield* d1Commands(ctx.db).run(findIssueProjectSql, { issueId, workspaceId: ctx.workspaceId })
  if (!issue) {
    return yield* Effect.fail(new NotFoundError('Issue not found'))
  }
  yield* assertProjectAccess(ctx, issue.projectId, {
    mode,
    notFoundMessage: 'Issue not found',
    projectLoadedFromWorkspaceRow: true,
  })
  return issue.projectId
})

export const hasProjectAccess = Effect.fn('hasProjectAccess')(function* (
  ctx: ServiceCtx,
  projectId: string,
  mode: AccessMode = 'read',
): Effect.fn.Return<boolean> {
  if (isWorkspaceAdmin(ctx.role)) {
    return true
  }
  const role = yield* effectiveProjectRole(ctx, projectId)
  if (Predicate.isNullish(role)) {
    return false
  }
  return mode === 'read' || canWriteProject(role)
})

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

export const visibleProjectIds = Effect.fn('visibleProjectIds')(function* (
  ctx: ServiceCtx,
): Effect.fn.Return<string[]> {
  if (isWorkspaceAdmin(ctx.role)) {
    const rows = yield* d1Commands(ctx.db).run(listWorkspaceProjectIdsSql, { workspaceId: ctx.workspaceId })
    return rows.map((row) => row.id)
  }

  const rows = yield* d1Commands(ctx.db).run(listGrantedProjectIdsSql, {
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
  })
  return rows.map((row) => row.id)
})

export const requireWorkspaceMember = Effect.fn('requireWorkspaceMember')(function* (
  ctx: Pick<ServiceCtx, 'db' | 'workspaceId'>,
  userId: string,
  field = 'assigneeId',
): Effect.fn.Return<void, ValidationError> {
  const member = yield* d1Commands(ctx.db).run(findWorkspaceMemberIdSql, { userId, workspaceId: ctx.workspaceId })
  if (!member) {
    yield* Effect.fail(
      new ValidationError(validationIssues([], { [field]: ['User is not a member of this workspace'] })),
    )
  }
})

export const usersWithProjectReadAccess = Effect.fn('usersWithProjectReadAccess')(function* (
  ctx: Pick<ServiceCtx, 'db' | 'workspaceId'>,
  projectId: string | null | undefined,
  userIds: string[],
): Effect.fn.Return<Set<string>> {
  if (Array.isReadonlyArrayEmpty(userIds)) {
    return new Set()
  }
  const userIdsJson = JSON.stringify(userIds)
  if (Predicate.isNullish(projectId)) {
    const members = yield* d1Commands(ctx.db).run(listWorkspaceMembersByIdsSql, {
      userIdsJson,
      workspaceId: ctx.workspaceId,
    })
    return new Set(members.map((member) => member.userId))
  }
  const members = yield* d1Commands(ctx.db).run(listWorkspaceMembersWithProjectGrantSql, {
    projectId,
    userIdsJson,
    workspaceId: ctx.workspaceId,
  })
  return new Set(
    members
      .filter((member) => (isWorkspaceRole(member.role) && isWorkspaceAdmin(member.role)) || Boolean(member.hasGrant))
      .map((member) => member.userId),
  )
})
