import { Effect, Predicate } from 'effect'

import { decodeStatusCategory } from '#db/decoders.ts'
import type { StatusCategory } from '#db/decoders.ts'
import { d1Queries } from '#db/reylo.ts'

import type { DataQueryError } from './errors.ts'
import listTaskStatusesSql from './sql/list-task-statuses.sql'

export interface TaskStatusRow {
  id: string
  workspace_id: string
  key: string
  name: string
  category: StatusCategory
  position: number
  is_default: number
  is_review_step: number
  color?: string
}

export const listTaskStatuses = function listTaskStatuses(
  db: D1Database,
  workspaceId: string,
): Effect.Effect<TaskStatusRow[], DataQueryError> {
  return d1Queries(db)
    .run('listTaskStatuses', listTaskStatusesSql, { workspaceId })
    .pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) =>
          decodeStatusCategory('listTaskStatuses', row.category).pipe(
            Effect.map((category) => {
              const result: TaskStatusRow = {
                category,
                id: row.id,
                is_default: row.is_default,
                is_review_step: row.is_review_step,
                key: row.key,
                name: row.name,
                position: row.position,
                workspace_id: row.workspace_id,
              }
              if (Predicate.isNotNullish(row.color)) {
                result.color = row.color
              }
              return result
            }),
          ),
        ),
      ),
    )
}
