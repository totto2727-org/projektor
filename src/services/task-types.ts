import { asc, eq, getTableColumns } from 'drizzle-orm'
import type { Types } from 'effect'

import { drizzle, schema } from '#db'

import { queryEffect } from './errors.ts'

const { workspaceId: workspaceColumn, isDefault, ...columns } = getTableColumns(schema.taskTypes)
const selectedColumns = { ...columns, workspace_id: workspaceColumn, is_default: isDefault }

export const listTaskTypes = function listTaskTypes(
  db: D1Database,
  workspaceId: string,
): ReturnType<typeof queryEffect<Types.Simplify<TaskTypeRow>[]>> {
  return queryEffect('listTaskTypes', () =>
    drizzle(db, { schema })
      .select(selectedColumns)
      .from(schema.taskTypes)
      .where(eq(schema.taskTypes.workspaceId, workspaceId))
      .orderBy(asc(schema.taskTypes.position), asc(schema.taskTypes.name)),
  )
}
export type TaskTypeRow = Omit<typeof schema.taskTypes.$inferSelect, 'isDefault' | 'workspaceId'> & {
  workspace_id: string
  is_default: number
}
