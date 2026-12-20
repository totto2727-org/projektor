import { Array, Effect, Iterable, Predicate } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import type { CustomFieldType } from '#db/decoders.ts'
import { d1Queries, runDynamicD1All } from '#db/reylo.ts'
import type { SqlPredicate } from '#db/reylo.ts'

import type { DataQueryError } from './errors.ts'
import batchLoadCustomFieldsSql from './sql/batch-load-custom-fields.sql'

export interface CustomFieldValue {
  key: string
  label: string
  type: string
  value: string
}

interface CustomFieldDefinitionRow {
  id: string
  workspaceId: string
  projectId: string | null
  key: string
  label: string
  type: CustomFieldType
  options: string | null
  isInternal: number
  createdAt: number
}

export type CustomFieldDefinition = Omit<CustomFieldDefinitionRow, 'projectId' | 'options' | 'isInternal'> & {
  isInternal: boolean
  projectId?: string
  options?: unknown
}

const readDefinition = function readDefinition(row: CustomFieldDefinitionRow): CustomFieldDefinition {
  const parsedOptions: unknown = isNonEmptyText(row.options) ? JSON.parse(row.options) : undefined
  return {
    createdAt: row.createdAt,
    id: row.id,
    isInternal: Boolean(row.isInternal),
    key: row.key,
    label: row.label,
    type: row.type,
    workspaceId: row.workspaceId,
    ...(Predicate.isNotNullish(row.projectId) ? { projectId: row.projectId } : undefined),
    ...(Predicate.isNotNullish(parsedOptions) ? { options: parsedOptions } : undefined),
  }
}

export { inChunks } from './commands/sql.ts'

export const listCustomFieldDefs = function listCustomFieldDefs(
  db: D1Database,
  workspaceId: string,
  options?: { projectId?: string; visibility?: SqlPredicate },
): Effect.Effect<CustomFieldDefinition[], DataQueryError> {
  const projectId = options?.projectId
  const visibility = options?.visibility
  const clauses = ['custom_field_definitions.workspace_id = ?']
  const params: unknown[] = [workspaceId]
  if (visibility) {
    clauses.push(`(custom_field_definitions.project_id IS NULL OR (${visibility.sql}))`)
    params.push(...visibility.params)
  }
  if (Predicate.isNotNullish(projectId)) {
    clauses.push('(custom_field_definitions.project_id IS NULL OR custom_field_definitions.project_id = ?)')
    params.push(projectId)
  }
  const statement: SqlPredicate = {
    params,
    sql: `SELECT
      id,
      workspace_id AS workspaceId,
      project_id AS projectId,
      key,
      label,
      type,
      options,
      is_internal AS isInternal,
      created_at AS createdAt
    FROM custom_field_definitions
    WHERE ${clauses.join(' AND ')}
    ORDER BY custom_field_definitions.created_at ASC`,
  }
  return runDynamicD1All<CustomFieldDefinitionRow>(db, 'listCustomFieldDefs', statement).pipe(
    Effect.map((rows) => rows.map((row) => readDefinition(row))),
  )
}

export const batchLoadCustomFields = function batchLoadCustomFields(
  db: D1Database,
  workspaceId: string,
  issueIds: string[],
): Effect.Effect<Record<string, CustomFieldValue[]>, DataQueryError> {
  if (Array.isReadonlyArrayEmpty(issueIds)) {
    return Effect.succeed(Object.fromEntries<CustomFieldValue[]>([]))
  }
  return d1Queries(db)
    .run('batchLoadCustomFields', batchLoadCustomFieldsSql, {
      issueIdsJson: JSON.stringify(issueIds),
      workspaceId,
    })
    .pipe(
      Effect.map((rows) => {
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
      }),
    )
}
