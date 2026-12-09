import { Array, Effect, Iterable, Predicate, Schema, String } from 'effect'

import { ISSUE_REF_PATTERN } from '#contracts/issue-ref.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { CustomFieldTypeSchema } from '#db/decoders.ts'
import type { CustomFieldType } from '#db/decoders.ts'
import { d1Queries, runDynamicD1All, runDynamicD1First } from '#db/reylo.ts'
import type { SqlPredicate } from '#db/reylo.ts'

import { batchLoadCustomFields } from './custom-fields.ts'
import type { CustomFieldValue } from './custom-fields.ts'
import { DataQueryError } from './errors.ts'
import { buildListWhere, decodeIssueRow } from './issue-query-filters.ts'
import type { IssueListOptions, IssueRow, RawIssueDbRow } from './issue-query-filters.ts'
import findIssueCustomFieldSql from './sql/find-issue-custom-field.sql'
import findIssueIdByRefSql from './sql/find-issue-id-by-ref.sql'
import getChildRollupsSql from './sql/get-child-rollups.sql'
import getIssueByIdSql from './sql/get-issue-by-id.sql'
import getIssueByRefSql from './sql/get-issue-by-ref.sql'
import resolveIssueRefsSql from './sql/resolve-issue-refs.sql'

export { ISSUE_REF_PATTERN } from '#contracts/issue-ref.ts'
export type { IssueListOptions, IssueRow } from './issue-query-filters.ts'

const isCustomFieldType = Schema.is(CustomFieldTypeSchema)

export interface ChildRollup {
  total: number
  byStatus: Record<string, number>
  done: number
  remaining: number
}

export const computeChildRollup = function computeChildRollup(rows: { status: string; count: number }[]): ChildRollup {
  const emptyChildCount = 0
  const total = Iterable.reduce(rows, emptyChildCount, (count, row) => count + row.count)
  const byStatus = Object.fromEntries(rows.map(({ status, count }) => [status, count]))
  const { done: completed = 0, cancelled = 0 } = byStatus
  const done = completed + cancelled
  return { byStatus, done, remaining: total - done, total }
}

interface RawIssueListDbRow extends RawIssueDbRow {
  assignee_name: string | null
}

const ISSUE_SELECT_COLUMNS = `issues.id,
  issues.workspace_id,
  issues.project_id,
  issues.number,
  issues.title,
  issues.body,
  issues.status,
  issues.priority,
  issues.assignee_id,
  issues.labels,
  issues.parent_id,
  issues.type_id,
  issues.status_id,
  task_statuses.category AS status_category,
  issues.sprint_id,
  issues.created_by_id,
  issues.author_kind,
  issues.created_at,
  issues.updated_at,
  issues.completed_at,
  issues.needs_audit,
  projects.key AS project_key,
  projects.name AS project_name,
  task_types.key AS type_key,
  task_types.name AS type_name,
  task_statuses.key AS status_key,
  task_statuses.name AS status_name`

export type IssueListRow = Omit<IssueRow, 'body'> & {
  body?: string
  assignee_name?: string
  customFields: CustomFieldValue[]
  rollup?: ChildRollup
}

export interface IssuePage {
  items: IssueListRow[]
  nextCursor?: string
  total?: number
}

const NEXT_PAGE_LOOKAHEAD_ROWS = 1

export const getIssue = function getIssue(
  db: D1Database,
  workspaceId: string,
  options: { id?: string; ref?: string },
): Effect.Effect<IssueRow | undefined, DataQueryError> {
  const { id, ref } = options
  if (isNonEmptyText(id)) {
    return d1Queries(db)
      .run('getIssue', getIssueByIdSql, { id, workspaceId })
      .pipe(Effect.map((row) => (row ? decodeIssueRow(row) : undefined)))
  }
  const match = Predicate.isNullish(ref) ? undefined : ISSUE_REF_PATTERN.exec(ref)
  if (!match) {
    return Effect.succeed(undefined)
  }
  return d1Queries(db)
    .run('getIssue', getIssueByRefSql, { number: Number(match[2]), projectKey: match[1], workspaceId })
    .pipe(Effect.map((row) => (row ? decodeIssueRow(row) : undefined)))
}

export const findIssueIdByRef = function findIssueIdByRef(
  db: D1Database,
  workspaceId: string,
  ref: string,
): Effect.Effect<string | undefined, DataQueryError> {
  const match = ISSUE_REF_PATTERN.exec(ref)
  if (!match) {
    return Effect.succeed(undefined)
  }
  return d1Queries(db)
    .run('findIssueIdByRef', findIssueIdByRefSql, { number: Number(match[2]), projectKey: match[1], workspaceId })
    .pipe(Effect.map((row) => row?.id))
}

export const findIssueCustomField = function findIssueCustomField(
  db: D1Database,
  workspaceId: string,
  key: string,
): Effect.Effect<{ id: string; type: CustomFieldType } | undefined, DataQueryError> {
  return d1Queries(db)
    .run('findIssueCustomField', findIssueCustomFieldSql, { key, workspaceId })
    .pipe(
      Effect.flatMap((row) => {
        if (!row) {
          return Effect.succeed(undefined)
        }
        return isCustomFieldType(row.type)
          ? Effect.succeed({ id: row.id, type: row.type })
          : Effect.fail(
              new DataQueryError({
                cause: { expected: 'CustomFieldType', value: row.type },
                operation: 'findIssueCustomField',
              }),
            )
      }),
    )
}

export const getChildRollups = function getChildRollups(
  db: D1Database,
  workspaceId: string,
  parentIds: string[],
): Effect.Effect<ReadonlyMap<string, ChildRollup>, DataQueryError> {
  if (Array.isReadonlyArrayEmpty(parentIds)) {
    return Effect.succeed(new Map<string, ChildRollup>())
  }
  return d1Queries(db)
    .run('getChildRollups', getChildRollupsSql, {
      parentIdsJson: JSON.stringify(parentIds),
      workspaceId,
    })
    .pipe(
      Effect.map((rows) => {
        const grouped = Map.groupBy(rows, (row) => row.parent_id)
        return new Map(parentIds.map((id) => [id, computeChildRollup(grouped.get(id) ?? [])]))
      }),
    )
}

export const getIssueExtras = function getIssueExtras(
  db: D1Database,
  workspaceId: string,
  issueId: string,
): Effect.Effect<{ rollup: ChildRollup; customFields: CustomFieldValue[] }, DataQueryError> {
  return Effect.gen(function* () {
    const rollups = yield* getChildRollups(db, workspaceId, [issueId])
    const fields = yield* batchLoadCustomFields(db, workspaceId, [issueId])
    return {
      customFields: fields[issueId] ?? [],
      rollup: rollups.get(issueId) ?? computeChildRollup([]),
    }
  })
}

const buildIssuePageStatement = (baseWhere: SqlPredicate, options: IssueListOptions): SqlPredicate => {
  const clauses = [baseWhere.sql]
  const params = [...baseWhere.params]
  const { cursor } = options
  if (cursor) {
    if (Predicate.isNullish(cursor.id)) {
      clauses.push('issues.created_at < ?')
      params.push(cursor.createdAt)
    } else {
      clauses.push('(issues.created_at < ? OR (issues.created_at = ? AND issues.id < ?))')
      params.push(cursor.createdAt, cursor.createdAt, cursor.id)
    }
  }
  params.push(options.limit + NEXT_PAGE_LOOKAHEAD_ROWS)
  return {
    params,
    sql: `SELECT ${ISSUE_SELECT_COLUMNS}, users.name AS assignee_name
    FROM issues
    LEFT JOIN users ON issues.assignee_id = users.id
    LEFT JOIN projects ON issues.project_id = projects.id
    LEFT JOIN task_types ON issues.type_id = task_types.id
    LEFT JOIN task_statuses ON issues.status_id = task_statuses.id
    WHERE ${clauses.join(' AND ')}
    ORDER BY issues.created_at DESC, issues.id DESC
    LIMIT ?`,
  }
}

const projectListRow = (
  raw: RawIssueListDbRow,
  extras: Readonly<{
    fields: Record<string, CustomFieldValue[]>
    includeBody: boolean
    rollups: false | ReadonlyMap<string, ChildRollup>
  }>,
): IssueListRow => {
  const { body, ...row } = decodeIssueRow(raw)
  const item: IssueListRow = Object.assign(row, { customFields: extras.fields[row.id] ?? [] })
  if (Predicate.isNotNullish(raw.assignee_name)) {
    item.assignee_name = raw.assignee_name
  }
  if (extras.includeBody) {
    item.body = body
  }
  if (extras.rollups !== false) {
    item.rollup = extras.rollups.get(row.id) ?? computeChildRollup([])
  }
  return item
}

export const listIssues = function listIssues(
  db: D1Database,
  workspaceId: string,
  options: IssueListOptions,
): Effect.Effect<IssuePage, DataQueryError> {
  return Effect.gen(function* () {
    const baseWhere = buildListWhere(workspaceId, options)
    const totalRow = options.cursor
      ? undefined
      : yield* runDynamicD1First<{ total: number }>(db, 'listIssues', {
          params: baseWhere.params,
          sql: `SELECT COUNT(*) AS total FROM issues WHERE ${baseWhere.sql}`,
        })
    const rows = yield* runDynamicD1All<RawIssueListDbRow>(
      db,
      'listIssues',
      buildIssuePageStatement(baseWhere, options),
    )
    const hasMore = rows.length > options.limit
    const pageItems = hasMore ? rows.toSpliced(options.limit) : rows
    const last = Array.isReadonlyArrayNonEmpty(pageItems) ? Array.lastNonEmpty(pageItems) : undefined
    const ids = pageItems.map((item) => item.id)
    const fields = yield* batchLoadCustomFields(db, workspaceId, ids)
    const rollups = options.includeRollups === true && (yield* getChildRollups(db, workspaceId, ids))
    const includeBody = options.includeBody === true
    const items = pageItems.map((raw) => projectListRow(raw, { fields, includeBody, rollups }))
    return {
      items,
      ...(Predicate.isNotNullish(totalRow?.total) ? { total: totalRow.total } : undefined),
      ...(hasMore && last ? { nextCursor: `${last.created_at}:${last.id}` } : undefined),
    } satisfies IssuePage
  })
}

export interface IssueBatchOptions {
  visibility?: SqlPredicate
  refs?: string[]
  ids?: string[]
  includeBody?: boolean
}

type IssueBatchItem = Omit<IssueRow, 'body'> & {
  body?: string
  customFields: CustomFieldValue[]
}

interface IssueBatch {
  items: IssueBatchItem[]
  missing: string[]
}

const parseBatchRef = function parseBatchRef(ref: string): [key: string, number: number] {
  // oxlint-disable-next-line typescript/no-non-null-assertion -- The command validates refs; direct queries preserve the native capture-access TypeError in DataQueryError.
  const match = ISSUE_REF_PATTERN.exec(ref)!
  return [match[1], Number(match[2])]
}

export const getIssuesBatch = function getIssuesBatch(
  db: D1Database,
  workspaceId: string,
  options: IssueBatchOptions,
): Effect.Effect<IssueBatch, DataQueryError> {
  return Effect.gen(function* () {
    const refs = options.refs ?? []
    const requestedRefs = yield* Effect.try({
      catch: (cause) => new DataQueryError({ cause, operation: 'getIssuesBatch' }),
      try: () => refs.map((ref) => parseBatchRef(ref)),
    })
    const resolved = Array.isArrayNonEmpty(requestedRefs)
      ? yield* d1Queries(db).run('getIssuesBatch', resolveIssueRefsSql, {
          refsJson: JSON.stringify(requestedRefs),
          workspaceId,
        })
      : []
    const idsByRef = new Map(resolved.map(({ id, key, number }) => [`${key}-${number}`, id]))
    const order = requestedRefs.map(([key, number], index) => ({
      id: idsByRef.get(`${key}-${number}`),
      requested: refs[index],
    }))
    Iterable.forEach(options.ids ?? [], (id) => {
      order.push({ id, requested: id })
    })
    const ids = [...new Set(order.flatMap(({ id }) => (Predicate.isNullish(id) || String.isEmpty(id) ? [] : [id])))]
    const clauses = ['issues.workspace_id = ?', 'issues.id IN (SELECT value FROM json_each(?))']
    const params: unknown[] = [workspaceId, JSON.stringify(ids)]
    if (options.visibility) {
      clauses.push(`(${options.visibility.sql})`)
      params.push(...options.visibility.params)
    }
    const rows = Array.isArrayNonEmpty(ids)
      ? yield* runDynamicD1All<RawIssueDbRow>(db, 'getIssuesBatch', {
          params,
          sql: `SELECT ${ISSUE_SELECT_COLUMNS}
          FROM issues
          LEFT JOIN projects ON issues.project_id = projects.id
          LEFT JOIN task_types ON issues.type_id = task_types.id
          LEFT JOIN task_statuses ON issues.status_id = task_statuses.id
          WHERE ${clauses.join(' AND ')}`,
        })
      : []

    const fields = yield* batchLoadCustomFields(
      db,
      workspaceId,
      rows.map((row) => row.id),
    )
    const rowsById = new Map(
      rows.map((raw) => {
        const { body, ...row } = decodeIssueRow(raw)
        const item: IssueBatchItem = Object.assign(row, { customFields: fields[row.id] ?? [] })
        if (options.includeBody === true) {
          item.body = body
        }
        return [row.id, item]
      }),
    )
    const items: IssueBatchItem[] = []
    const missing: string[] = []
    const seen = new Set<string>()
    Iterable.forEach(order, (entry) => {
      const row = isNonEmptyText(entry.id) ? rowsById.get(entry.id) : undefined
      if (!row) {
        if (!missing.includes(entry.requested)) {
          missing.push(entry.requested)
        }
        return
      }
      if (seen.has(row.id)) {
        return
      }
      seen.add(row.id)
      items.push(row)
    })
    return { items, missing }
  })
}
