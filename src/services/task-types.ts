import { asc, eq, getTableColumns } from 'drizzle-orm'
import { Predicate } from 'effect'

import { drizzle, schema } from '#db'

import { queryEffect } from './errors.ts'

const { workspaceId: workspaceColumn, isDefault, ...columns } = getTableColumns(schema.taskTypes)
const selectedColumns = { ...columns, workspace_id: workspaceColumn, is_default: isDefault }

export const listTaskTypes = function listTaskTypes(
  db: D1Database,
  workspaceId: string,
): ReturnType<typeof queryEffect<TaskTypeRow[]>> {
  return queryEffect('listTaskTypes', async () => {
    const rows = await drizzle(db, { schema })
      .select(selectedColumns)
      .from(schema.taskTypes)
      .where(eq(schema.taskTypes.workspaceId, workspaceId))
      .orderBy(asc(schema.taskTypes.position), asc(schema.taskTypes.name))
    return rows.map(({ color, icon, ...type }) => {
      const result: TaskTypeRow = type
      if (Predicate.isNotNullish(color)) {
        result.color = color
      }
      if (Predicate.isNotNullish(icon)) {
        result.icon = icon
      }
      return result
    })
  })
}
export type TaskTypeRow = Omit<typeof schema.taskTypes.$inferSelect, 'isDefault' | 'workspaceId' | 'color' | 'icon'> & {
  workspace_id: string
  is_default: number
  color?: string
  icon?: string
}
