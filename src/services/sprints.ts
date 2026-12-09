import { Effect, Predicate } from 'effect'

import { decodeSprintStatus } from '#db/decoders.ts'
import type { SprintStatus } from '#db/decoders.ts'
import { d1Queries } from '#db/reylo.ts'

import type { DataQueryError } from './errors.ts'
import findSprintByIdSql from './sql/find-sprint-by-id.sql'
import listSprintsSql from './sql/list-sprints.sql'

export interface Sprint {
  id: string
  workspaceId: string
  projectId: string
  name: string
  status: SprintStatus
  createdAt: number
  updatedAt: number
  goal?: string
  startDate?: number
  endDate?: number
}

export type ListSprintsOptions = Readonly<{ projectId: string }>

const decodeSprintRow = (
  operation: string,
  row: Readonly<{
    createdAt: number
    endDate: number | null
    goal: string | null
    id: string | null
    name: string
    projectId: string
    startDate: number | null
    status: string
    updatedAt: number
    workspaceId: string
  }>,
): Effect.Effect<Sprint, DataQueryError> =>
  decodeSprintStatus(operation, row.status).pipe(
    Effect.map((status) => ({
      createdAt: row.createdAt,
      id: row.id ?? '',
      name: row.name,
      projectId: row.projectId,
      status,
      updatedAt: row.updatedAt,
      workspaceId: row.workspaceId,
      ...(Predicate.isNotNullish(row.goal) ? { goal: row.goal } : undefined),
      ...(Predicate.isNotNullish(row.startDate) ? { startDate: row.startDate } : undefined),
      ...(Predicate.isNotNullish(row.endDate) ? { endDate: row.endDate } : undefined),
    })),
  )

/**
 * Caller validates options and authorizes project access before executing.
 *
 * @param {D1Database} db Database that stores sprints.
 * @param {string} workspaceId Workspace that owns the project.
 * @param {ListSprintsOptions} opts Validated project selection.
 * @returns {Effect.Effect<Sprint[], DataQueryError>} An Effect that reads the project's sprints in creation order.
 */
export const listSprints = function listSprints(
  db: D1Database,
  workspaceId: string,
  opts: ListSprintsOptions,
): Effect.Effect<Sprint[], DataQueryError> {
  return d1Queries(db)
    .run('listSprints', listSprintsSql, { projectId: opts.projectId, workspaceId })
    .pipe(Effect.flatMap((rows) => Effect.forEach(rows, (row) => decodeSprintRow('listSprints', row))))
}

/**
 * Missing rows carry no application-level not-found semantics.
 *
 * @param {D1Database} db Database that stores sprints.
 * @param {string} workspaceId Workspace that owns the sprint.
 * @param {string} id Identifier of the sprint to find.
 * @returns {Effect.Effect<Sprint | undefined, DataQueryError>} An Effect that reads the matching sprint or undefined.
 */
export const findSprintById = function findSprintById(
  db: D1Database,
  workspaceId: string,
  id: string,
): Effect.Effect<Sprint | undefined, DataQueryError> {
  return d1Queries(db)
    .run('findSprintById', findSprintByIdSql, { id, workspaceId })
    .pipe(Effect.flatMap((row) => (row ? decodeSprintRow('findSprintById', row) : Effect.succeed(undefined))))
}
