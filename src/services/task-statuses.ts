import { asc, eq, getTableColumns } from 'drizzle-orm'
import type { Types } from 'effect'

import { drizzle, schema } from '#db'

import { queryEffect } from './errors.ts'

const { workspaceId: workspaceColumn, isDefault, isReviewStep, ...columns } = getTableColumns(schema.taskStatuses)
const selectedColumns = {
  ...columns,
  workspace_id: workspaceColumn,
  is_default: isDefault,
  is_review_step: isReviewStep,
}

export const listTaskStatuses = function listTaskStatuses(
  db: D1Database,
  workspaceId: string,
): ReturnType<typeof queryEffect<Types.Simplify<TaskStatusRow>[]>> {
  return queryEffect('listTaskStatuses', () =>
    drizzle(db, { schema })
      .select(selectedColumns)
      .from(schema.taskStatuses)
      .where(eq(schema.taskStatuses.workspaceId, workspaceId))
      .orderBy(asc(schema.taskStatuses.position), asc(schema.taskStatuses.name)),
  )
}
export type TaskStatusRow = typeof schema.taskStatuses.$inferSelect extends infer R
  ? Omit<R, 'isDefault' | 'isReviewStep' | 'workspaceId'> & {
      workspace_id: string
      is_default: number
      is_review_step: number
    }
  : never
