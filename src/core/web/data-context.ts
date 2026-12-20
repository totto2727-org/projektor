import { Predicate } from 'effect'

import { projectGrantVisibilityPredicate } from '#commands/access.ts'
import { ApiError } from '#contracts/errors.ts'
import { HTTP_INTERNAL_SERVER_ERROR } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { requireDataWorkspace } from '#contracts/web-data.ts'
import type { SqlPredicate } from '#db/reylo.ts'

import type { RequestScope, WorkspaceMembership } from './scope.ts'

export {
  authorizeDataEntity,
  checkedPageRead,
  dataError,
  requireAuthenticatedDataSession,
  requireBrowserDataRequest,
  requireDataProject,
  requireDataWorkspace,
} from '#contracts/web-data.ts'

const hasPrepareMethod = function hasPrepareMethod(value: unknown): boolean {
  const present = Boolean(value)
  return present && Predicate.isFunction(Reflect.get(new Object(value), 'prepare', value))
}

export const requireDataDatabase = function requireDataDatabase(db: D1Database): D1Database {
  if (!hasPrepareMethod(db)) {
    throw new ApiError({
      kind: 'configuration',
      message: 'The application database is not configured.',
      status: HTTP_INTERNAL_SERVER_ERROR,
    })
  }
  return db
}

export const visibleProjectPredicate = function visibleProjectPredicate(
  scope: RequestScope,
  workspaceId: string,
  projectColumn: string,
): SqlPredicate | undefined {
  const workspace = requireDataWorkspace(scope, workspaceId)
  return projectGrantVisibilityPredicate(workspace.role, () => scope.user.id, projectColumn)
}

export const listedProjectPredicate = function listedProjectPredicate(
  scope: RequestScope,
  workspaceId: string,
  { column, selectedProjectId }: { column: string; selectedProjectId?: string },
): SqlPredicate {
  const grant = visibleProjectPredicate(scope, workspaceId, column)
  const listed: SqlPredicate = isNonEmptyText(selectedProjectId)
    ? {
        params: [workspaceId, selectedProjectId],
        sql: `EXISTS (
          SELECT 1 FROM projects AS listed_project
          WHERE listed_project.id = ${column} AND listed_project.workspace_id = ? AND (listed_project.archived_at IS NULL OR listed_project.id = ?)
        )`,
      }
    : {
        params: [workspaceId],
        sql: `EXISTS (
          SELECT 1 FROM projects AS listed_project
          WHERE listed_project.id = ${column} AND listed_project.workspace_id = ? AND listed_project.archived_at IS NULL
        )`,
      }
  return grant ? { params: [...grant.params, ...listed.params], sql: `(${grant.sql} AND ${listed.sql})` } : listed
}

interface DataContext {
  db: D1Database
  scope: RequestScope
  workspace: WorkspaceMembership
  workspaceId: string
  userId: string
  visibility: (projectColumn: string) => SqlPredicate | undefined
}

export const makeDataContext = function makeDataContext(
  services: Readonly<{ db: D1Database }>,
  scope: RequestScope,
  workspaceId?: string,
): DataContext {
  const workspace = requireDataWorkspace(scope, workspaceId)
  return fieldsInOrder([
    ['db', requireDataDatabase(services.db)],
    ['scope', scope],
    ['workspace', workspace],
    ['workspaceId', workspace.id],
    ['userId', scope.user.id],
    [
      'visibility',
      (projectColumn: string): SqlPredicate | undefined => visibleProjectPredicate(scope, workspace.id, projectColumn),
    ],
  ])
}
