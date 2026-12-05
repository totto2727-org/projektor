import type { D1Database } from '@cloudflare/workers-types'
import { sql } from 'drizzle-orm'
import type { Column, SQL } from 'drizzle-orm'
import { Predicate } from 'effect'

import { projectGrantVisibilityPredicate } from '#commands/access.ts'
import { ApiError } from '#contracts/errors.ts'
import { HTTP_INTERNAL_SERVER_ERROR } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { requireDataWorkspace } from '#contracts/web-data.ts'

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
      status: HTTP_INTERNAL_SERVER_ERROR,
      message: 'The application database is not configured.',
    })
  }
  return db
}

export const visibleProjectPredicate = function visibleProjectPredicate(
  scope: RequestScope,
  workspaceId: string,
  projectColumn: Column | SQL,
): SQL | undefined {
  const workspace = requireDataWorkspace(scope, workspaceId)
  return projectGrantVisibilityPredicate(workspace.role, () => scope.user.id, projectColumn)
}

export const listedProjectPredicate = function listedProjectPredicate(
  scope: RequestScope,
  workspaceId: string,
  { column, selectedProjectId }: { column: Column | SQL; selectedProjectId?: string },
): SQL {
  const grant = visibleProjectPredicate(scope, workspaceId, column)
  const archiveVisibility = isNonEmptyText(selectedProjectId)
    ? sql`(listed_project.archived_at IS NULL OR listed_project.id = ${selectedProjectId})`
    : sql`listed_project.archived_at IS NULL`
  const listed = sql`EXISTS (
    SELECT 1 FROM projects AS listed_project
    WHERE listed_project.id = ${column} AND listed_project.workspace_id = ${workspaceId} AND ${archiveVisibility}
  )`
  return grant ? sql`(${grant} AND ${listed})` : listed
}

interface DataContext {
  db: D1Database
  scope: RequestScope
  workspace: WorkspaceMembership
  workspaceId: string
  userId: string
  visibility: (projectColumn: Column | SQL) => SQL | undefined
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
      (projectColumn: Column | SQL): SQL | undefined => visibleProjectPredicate(scope, workspace.id, projectColumn),
    ],
  ])
}
