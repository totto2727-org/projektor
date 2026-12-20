import { Array, Effect, Predicate } from 'effect'

import { ApiError, ScopeError } from '#contracts/errors.ts'
import { HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { andPredicates } from '#db/reylo.ts'
import type { SqlPredicate } from '#db/reylo.ts'
import { listProjects } from '#services/projects.ts'
import * as wikiData from '#services/wiki.ts'

import { dataError, requireDataProject, requireDataWorkspace, visibleProjectPredicate } from './data-context.ts'

type FirstParameter<Parameters> = Parameters extends [infer First, ...unknown[]] ? First : never

type WikiDatabase = FirstParameter<Parameters<typeof wikiData.findWikiPage>>
type WikiPage = NonNullable<Effect.Success<ReturnType<typeof wikiData.findWikiPage>>>
type WikiScope = FirstParameter<Parameters<typeof requireDataWorkspace>>
type WikiWorkspace = ReturnType<typeof requireDataWorkspace>

interface AuthorizedWikiPage {
  db: WikiDatabase
  workspace: WikiWorkspace
  page: WikiPage
}

const requireVisibleWikiProject = function requireVisibleWikiProject(
  db: WikiDatabase,
  workspaceId: string,
  visibility: SqlPredicate | undefined,
): Effect.Effect<void, ApiError | ScopeError> {
  return Effect.gen(function* () {
    const projects = yield* listProjects(db, workspaceId, { includeArchived: true, visibility }).pipe(
      Effect.mapError(dataError),
    )
    if (Array.isArrayEmpty(projects)) {
      yield* new ScopeError(HTTP_NOT_FOUND, 'Selected project is not accessible.')
    }
  })
}

/**
 * Apply the same workspace and grant policy to Wiki reads in SSR and server functions.
 *
 * @param {D1Database} db Database used for the page and project lookups.
 * @param {RequestScope} scope Authenticated browser scope for the current request.
 * @param {string} ref Page reference in the selected workspace.
 * @returns {Effect.Effect<AuthorizedWikiPage, ApiError | ScopeError>} An effect that yields the database, workspace and page after authorization.
 */
export const readAuthorizedWikiPage = function readAuthorizedWikiPage(
  db: WikiDatabase,
  scope: WikiScope,
  ref: string,
): Effect.Effect<AuthorizedWikiPage, ApiError | ScopeError> {
  return Effect.gen(function* () {
    const workspace = yield* Effect.try({
      catch: (cause) => (cause instanceof ScopeError ? cause : dataError(cause)),
      try: () => requireDataWorkspace(scope),
    })
    const page = yield* wikiData.findWikiPage(db, workspace.id, ref).pipe(Effect.mapError(dataError))
    if (!page) {
      return yield* new ApiError({ kind: 'http', status: HTTP_NOT_FOUND, message: 'Wiki page not found.' })
    }
    const projectId = page.project_id
    if (Predicate.isNotNullish(projectId)) {
      if (scope.projects.some((project) => project.id === projectId && project.workspace_id === workspace.id)) {
        yield* Effect.try({
          catch: (cause) => (cause instanceof ScopeError ? cause : dataError(cause)),
          try: () => requireDataProject(scope, projectId, workspace.id),
        })
      } else {
        const visibility = yield* Effect.try({
          catch: (cause) => (cause instanceof ScopeError ? cause : dataError(cause)),
          try: () =>
            andPredicates(
              { params: [projectId], sql: 'projects.id = ?' },
              visibleProjectPredicate(scope, workspace.id, 'projects.id'),
            ),
        })
        yield* requireVisibleWikiProject(db, workspace.id, visibility)
      }
    }
    return fieldsInOrder([
      ['db', db],
      ['workspace', workspace],
      ['page', page],
    ])
  })
}
