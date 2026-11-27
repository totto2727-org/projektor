import type { D1Database } from '@cloudflare/workers-types'
import type { Column, SQL } from 'drizzle-orm'
import { Predicate } from 'effect'

import { projectGrantVisibilityPredicate } from '#commands/access.ts'
import { ApiError } from '#contracts/errors.ts'
import { HTTP_INTERNAL_SERVER_ERROR } from '#contracts/http-status.ts'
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

export { projectSummaryVisibility } from './scope.ts'

const hasPrepareMethod = function hasPrepareMethod(value: unknown): boolean {
  const present = Boolean(value)
  return present && Predicate.isFunction(Reflect.get(new Object(value), 'prepare', value))
}

export const requireDataDatabase = function requireDataDatabase(db: D1Database): D1Database {
  if (!hasPrepareMethod(db)) {
    throw new ApiError('configuration', HTTP_INTERNAL_SERVER_ERROR, 'The application database is not configured.')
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
