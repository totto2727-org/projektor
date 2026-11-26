import { and, asc, eq, getTableColumns, inArray, isNull, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { Iterable, Predicate, Option } from 'effect'
import type { Effect } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { drizzle, schema } from '#db'

import { queryEffect } from './errors.ts'
import type { DataQueryError } from './errors.ts'

export interface CustomFieldValue {
  key: string
  label: string
  type: string
  value: string
}

type CustomFieldDefinition = Omit<typeof schema.customFieldDefinitions.$inferSelect, 'options'> & {
  options: string[] | null
}

const definitionColumns = getTableColumns(schema.customFieldDefinitions)
const selectedDefinition = {
  ...definitionColumns,
  options: sql`${definitionColumns.options}`.mapWith((value: string) =>
    isNonEmptyText(value) ? (JSON.parse(value) as string[]) : null,
  ),
}

/**
 * Leave room for workspace and other fixed predicates beneath D1's 100 bind cap.
 *
 * @param {Readonly<I[]>} items The ordered inputs to partition for D1.
 * @param {(chunk: I[]) => Promise<O[]>} op The function that processes one chunk and returns its result rows.
 * @returns {Promise<O[]>} The result rows in the order returned by each completed chunk.
 */
export const inChunks = async function inChunks<I, O>(
  items: Readonly<I[]>,
  op: (chunk: I[]) => Promise<O[]>,
): Promise<O[]> {
  const rows: O[] = []
  for (let index = 0; index < items.length; index += 90) {
    rows.push(...(await op(items.slice(index, index + 90))))
  }
  return rows
}

export const listCustomFieldDefs = function listCustomFieldDefs(
  db: D1Database,
  workspaceId: string,
  projectId?: string | null,
  visibility?: SQL,
): Effect.Effect<CustomFieldDefinition[], DataQueryError> {
  return queryEffect('listCustomFieldDefs', async () => {
    const orm = drizzle(db, { schema })
    const conditions: (SQL | undefined)[] = [eq(schema.customFieldDefinitions.workspaceId, workspaceId)]
    if (visibility) {
      conditions.push(or(isNull(schema.customFieldDefinitions.projectId), visibility))
    }
    const projectFilter = Option.fromUndefinedOr(projectId)
    if (Option.isSome(projectFilter)) {
      conditions.push(
        Predicate.isNullish(projectFilter.value)
          ? isNull(schema.customFieldDefinitions.projectId)
          : or(
              isNull(schema.customFieldDefinitions.projectId),
              eq(schema.customFieldDefinitions.projectId, projectFilter.value),
            ),
      )
    }
    return orm
      .select(selectedDefinition)
      .from(schema.customFieldDefinitions)
      .where(and(...conditions))
      .orderBy(asc(schema.customFieldDefinitions.createdAt))
  })
}

export const batchLoadCustomFields = function batchLoadCustomFields(
  db: D1Database,
  workspaceId: string,
  issueIds: Readonly<string[]>,
): Effect.Effect<Record<string, CustomFieldValue[]>, DataQueryError> {
  return queryEffect('batchLoadCustomFields', async () => {
    const orm = drizzle(db, { schema })
    const rows = await inChunks(issueIds, (chunk) =>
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
    const byIssue: Record<string, CustomFieldValue[]> = {}
    Iterable.forEach(rows, (row) => {
      ;(byIssue[row.issueId] ??= []).push({
        key: row.key,
        label: row.label,
        type: row.type,
        value: row.value,
      })
    })
    return byIssue
  })
}
