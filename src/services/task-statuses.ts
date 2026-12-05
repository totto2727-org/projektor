import { asc, eq, getTableColumns } from 'drizzle-orm'
import { Predicate } from 'effect'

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
): ReturnType<typeof queryEffect<TaskStatusRow[]>> {
  return queryEffect('listTaskStatuses', async () => {
    const rows = await drizzle(db, { schema })
      .select(selectedColumns)
      .from(schema.taskStatuses)
      .where(eq(schema.taskStatuses.workspaceId, workspaceId))
      .orderBy(asc(schema.taskStatuses.position), asc(schema.taskStatuses.name))
    return rows.map(({ color, ...status }) => {
      const result: TaskStatusRow = status
      if (Predicate.isNotNullish(color)) {
        result.color = color
      }
      return result
    })
  })
}
export type TaskStatusRow = Omit<
  typeof schema.taskStatuses.$inferSelect,
  'isDefault' | 'isReviewStep' | 'workspaceId' | 'color'
> & {
  workspace_id: string
  is_default: number
  is_review_step: number
  color?: string
}
