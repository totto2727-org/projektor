import { Effect, Predicate } from 'effect'

import { d1Queries } from '#db/reylo.ts'

import type { DataQueryError } from './errors.ts'
import listTaskTypesSql from './sql/list-task-types.sql'

export interface TaskTypeRow {
  id: string
  workspace_id: string
  key: string
  name: string
  position: number
  is_default: number
  color?: string
  icon?: string
}

export const listTaskTypes = function listTaskTypes(
  db: D1Database,
  workspaceId: string,
): Effect.Effect<TaskTypeRow[], DataQueryError> {
  return d1Queries(db)
    .run('listTaskTypes', listTaskTypesSql, { workspaceId })
    .pipe(
      Effect.map((rows) =>
        rows.map(({ color, icon, ...type }) => {
          const result: TaskTypeRow = type
          if (Predicate.isNotNullish(color)) {
            result.color = color
          }
          if (Predicate.isNotNullish(icon)) {
            result.icon = icon
          }
          return result
        }),
      ),
    )
}
