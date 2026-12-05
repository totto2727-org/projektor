import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { Iterable, Predicate } from 'effect'
import type { Effect } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { drizzle, schema } from '#db'

import { selectInChunks } from './commands/sql.ts'
import { queryEffect } from './errors.ts'
import type { DataQueryError } from './errors.ts'

export interface CustomFieldValue {
  key: string
  label: string
  type: string
  value: string
}

type CustomFieldDefinition = Omit<typeof schema.customFieldDefinitions.$inferSelect, 'projectId' | 'options'> & {
  projectId?: string
  options?: unknown
}

const readDefinition = function readDefinition({
  projectId,
  options,
  ...definition
}: typeof schema.customFieldDefinitions.$inferSelect): CustomFieldDefinition {
  const parsedOptions: unknown = isNonEmptyText(options) ? JSON.parse(options) : undefined
  return {
    ...definition,
    ...(Predicate.isNotNullish(projectId) ? { projectId } : undefined),
    ...(Predicate.isNotNullish(parsedOptions) ? { options: parsedOptions } : undefined),
  }
}

export { inChunks } from './commands/sql.ts'

export const listCustomFieldDefs = function listCustomFieldDefs(
  db: D1Database,
  workspaceId: string,
  options?: { projectId?: string; visibility?: SQL },
): Effect.Effect<CustomFieldDefinition[], DataQueryError> {
  return queryEffect('listCustomFieldDefs', async () => {
    const projectId = options?.projectId
    const visibility = options?.visibility
    const orm = drizzle(db, { schema })
    const conditions: (SQL | undefined)[] = [eq(schema.customFieldDefinitions.workspaceId, workspaceId)]
    if (visibility) {
      conditions.push(or(isNull(schema.customFieldDefinitions.projectId), visibility))
    }
    if (Predicate.isNotNullish(projectId)) {
      conditions.push(
        or(isNull(schema.customFieldDefinitions.projectId), eq(schema.customFieldDefinitions.projectId, projectId)),
      )
    }
    const rows = await orm
      .select()
      .from(schema.customFieldDefinitions)
      .where(and(...conditions))
      .orderBy(asc(schema.customFieldDefinitions.createdAt))
    return rows.map((row) => readDefinition(row))
  })
}

export const batchLoadCustomFields = function batchLoadCustomFields(
  db: D1Database,
  workspaceId: string,
  issueIds: Readonly<string[]>,
): Effect.Effect<Record<string, CustomFieldValue[]>, DataQueryError> {
  return queryEffect('batchLoadCustomFields', async () => {
    const orm = drizzle(db, { schema })
    const rows = await selectInChunks(orm, issueIds, (chunk) =>
      orm
        .select({
          issueId: schema.customFieldValues.issueId,
          key: schema.customFieldDefinitions.key,
          label: schema.customFieldDefinitions.label,
          type: schema.customFieldDefinitions.type,
          value: schema.customFieldValues.value,
        })
        .from(schema.customFieldValues)
        .innerJoin(
          schema.customFieldDefinitions,
          eq(schema.customFieldDefinitions.id, schema.customFieldValues.fieldId),
        )
        .where(
          and(
            inArray(schema.customFieldValues.issueId, chunk),
            eq(schema.customFieldDefinitions.workspaceId, workspaceId),
          ),
        ),
    )
    const byIssue = new Map<string, CustomFieldValue[]>()
    Iterable.forEach(rows, (row) => {
      const field = {
        key: row.key,
        label: row.label,
        type: row.type,
        value: row.value,
      }
      const fields = byIssue.get(row.issueId)
      if (Predicate.isNullish(fields)) {
        byIssue.set(row.issueId, [field])
      } else {
        fields.push(field)
      }
    })
    return Object.fromEntries(byIssue)
  })
}
