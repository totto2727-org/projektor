import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { Array, String, Iterable, Predicate, Effect } from 'effect'

import { ISSUE_REF_PATTERN } from '#contracts/issue-ref.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import type { ReviewFilter } from '#contracts/review-targets.ts'
import { drizzle, schema } from '#db'

import { selectInChunks } from './commands/sql.ts'
import { batchLoadCustomFields } from './custom-fields.ts'
import type { CustomFieldValue } from './custom-fields.ts'
import { queryEffect } from './errors.ts'
import type { DataQueryError } from './errors.ts'

export { ISSUE_REF_PATTERN } from '#contracts/issue-ref.ts'
export interface IssueListOptions {
  visibility?: SQL
  review?: ReviewFilter
  status?: typeof schema.issues.$inferSelect.status
  statusId?: string
  statusIds?: string
  category?: string
  priority?: typeof schema.issues.$inferSelect.priority
  priorities?: string
  projectId?: string
  assignee?: string
  parentId?: string
  noParent?: boolean
  typeId?: string
  excludeTypeIds?: string
  sprintId?: string
  completedAfter?: number
  completedBefore?: number
  updatedAfter?: number
  updatedBefore?: number
  needsAudit?: boolean
  includeRollups?: boolean
  includeBody?: boolean
  cursor?: { createdAt: number; id?: string }
  limit: number
  customField?: { id: string; op?: 'eq' | 'gt' | 'gte' | 'lt' | 'lte'; value?: string }
}
export interface ChildRollup {
  total: number
  byStatus: Record<string, number>
  done: number
  remaining: number
}
export const computeChildRollup = function computeChildRollup(
  rows: Readonly<{ status: string; count: number }[]>,
): ChildRollup {
  const byStatus: Record<string, number> = {}
  const emptyChildCount = 0
  const total = Iterable.reduce(rows, emptyChildCount, (count, row) => {
    byStatus[row.status] = row.count
    return count + row.count
  })
  const { done: completed = 0, cancelled = 0 } = byStatus
  const done = completed + cancelled
  return { total, byStatus, done, remaining: total - done }
}
const issueColumns = {
  id: schema.issues.id,
  workspace_id: schema.issues.workspaceId,
  project_id: schema.issues.projectId,
  number: schema.issues.number,
  title: schema.issues.title,
  body: schema.issues.body,
  status: schema.issues.status,
  priority: schema.issues.priority,
  assignee_id: schema.issues.assigneeId,
  labels: sql<string>`${schema.issues.labels}`,
  parent_id: schema.issues.parentId,
  type_id: schema.issues.typeId,
  status_id: schema.issues.statusId,
  status_category: schema.taskStatuses.category,
  sprint_id: schema.issues.sprintId,
  created_by_id: schema.issues.createdById,
  author_kind: schema.issues.authorKind,
  created_at: schema.issues.createdAt,
  updated_at: schema.issues.updatedAt,
  completed_at: schema.issues.completedAt,
  needs_audit: schema.issues.needsAudit,
  project_key: sql<string | null>`${schema.projects.key}`.as('project_key'),
  project_name: sql<string | null>`${schema.projects.name}`.as('project_name'),
  type_key: sql<string | null>`${schema.taskTypes.key}`.as('type_key'),
  type_name: sql<string | null>`${schema.taskTypes.name}`.as('type_name'),
  status_key: sql<string | null>`${schema.taskStatuses.key}`.as('status_key'),
  status_name: sql<string | null>`${schema.taskStatuses.name}`.as('status_name'),
}
// oxlint-disable-next-line typescript/explicit-function-return-type -- IssueRow derives its column types and left-join nullability from this Drizzle select.
const issueSelect = function issueSelect(db: D1Database) {
  return drizzle(db, { schema })
    .select(issueColumns)
    .from(schema.issues)
    .leftJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
    .leftJoin(schema.taskTypes, eq(schema.issues.typeId, schema.taskTypes.id))
    .leftJoin(schema.taskStatuses, eq(schema.issues.statusId, schema.taskStatuses.id))
}
export type IssueRow = NonNullable<Awaited<ReturnType<ReturnType<typeof issueSelect>['get']>>>
export type IssueListRow = Omit<NonNullable<IssueRow>, 'body'> & {
  body?: string
  assignee_name: string | null
  customFields: CustomFieldValue[]
  rollup?: ChildRollup
}
export interface IssuePage {
  items: IssueListRow[]
  nextCursor: string | null
  total: number | null
}

// Query one additional row to detect whether another page exists.
const NEXT_PAGE_LOOKAHEAD_ROWS = 1

/**
 * Reference syntax is validated by the application before calling. No authorization occurs here.
 *
 * @param {D1Database} db Database that stores issues and projects.
 * @param {string} workspaceId Workspace that owns the issue.
 * @param {object} options Issue ID or validated project reference.
 * @returns {Effect.Effect<IssueRow | undefined, DataQueryError>} The matching issue, if one exists.
 */
export const getIssue = function getIssue(
  db: D1Database,
  workspaceId: string,
  options: { id?: string; ref?: string },
): Effect.Effect<IssueRow | undefined, DataQueryError> {
  return queryEffect('getIssue', async () => {
    const { ref } = options
    const match = Predicate.isNullish(ref) ? undefined : ISSUE_REF_PATTERN.exec(ref)
    const { id } = options
    const predicate = isNonEmptyText(id)
      ? eq(schema.issues.id, id)
      : match && and(eq(schema.projects.key, match[1]), eq(schema.issues.number, Number(match[2])))
    return Predicate.isNullish(predicate)
      ? undefined
      : issueSelect(db)
          .where(and(eq(schema.issues.workspaceId, workspaceId), predicate))
          .get()
  })
}
export const findIssueIdByRef = function findIssueIdByRef(
  db: D1Database,
  workspaceId: string,
  ref: string,
): Effect.Effect<string | undefined, DataQueryError> {
  return queryEffect('findIssueIdByRef', async () => {
    const match = ISSUE_REF_PATTERN.exec(ref)
    const projectRef = match && and(eq(schema.projects.key, match[1]), eq(schema.issues.number, Number(match[2])))
    const row = projectRef
      ? await drizzle(db, { schema })
          .select({ id: schema.issues.id })
          .from(schema.issues)
          .innerJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
          .where(and(eq(schema.issues.workspaceId, workspaceId), projectRef))
          .get()
      : undefined
    return row?.id
  })
}
export const findIssueCustomField = function findIssueCustomField(
  db: D1Database,
  workspaceId: string,
  key: string,
): Effect.Effect<Pick<typeof schema.customFieldDefinitions.$inferSelect, 'id' | 'type'> | undefined, DataQueryError> {
  return queryEffect('findIssueCustomField', async () =>
    drizzle(db, { schema })
      .select({ id: schema.customFieldDefinitions.id, type: schema.customFieldDefinitions.type })
      .from(schema.customFieldDefinitions)
      .where(
        and(eq(schema.customFieldDefinitions.workspaceId, workspaceId), eq(schema.customFieldDefinitions.key, key)),
      )
      .get(),
  )
}
const reviewCondition = function reviewCondition(review: IssueListOptions['review']): SQL | undefined {
  if (review) {
    const status =
      review === 'active'
        ? sql`review_attachment.review_status IN ('fixing', 'in_review', 'changes_requested')`
        : sql`review_attachment.review_status = ${review}`
    return sql`EXISTS (SELECT 1 FROM attachments review_attachment
      WHERE review_attachment.entity_id = ${schema.issues.id}
        AND review_attachment.workspace_id = ${schema.issues.workspaceId}
        AND review_attachment.entity_type = 'issue' AND review_attachment.kind IN ('file', 'url')
        AND ${status})`
  }
  return undefined
}
const issueWorkflowConditions = function issueWorkflowConditions(options: IssueListOptions): (SQL | undefined)[] {
  const statusIds = options.statusIds
    ?.split(',')
    .map((statusId) => statusId.trim())
    .filter(Boolean)
  /*
   * Membership filters bind one JSON value instead of an input-scaled array, keeping
   * the complete filtered count and cursor page under D1's 100-parameter cap.
   */
  const priorities = options.priorities
    ?.split(',')
    .map((priority) => priority.trim())
    .filter(Boolean)
  return [
    reviewCondition(options.review),
    options.status ? eq(schema.issues.status, options.status) : undefined,
    isNonEmptyText(options.statusId) ? eq(schema.issues.statusId, options.statusId) : undefined,
    Predicate.isNotNullish(statusIds) && Array.isArrayNonEmpty(statusIds)
      ? sql`${schema.issues.statusId} IN (SELECT value FROM json_each(${JSON.stringify(statusIds)}))`
      : undefined,
    isNonEmptyText(options.category) ? eq(schema.issues.statusCategory, options.category) : undefined,
    Predicate.isNotNullish(options.needsAudit) ? eq(schema.issues.needsAudit, options.needsAudit) : undefined,
    options.priority ? eq(schema.issues.priority, options.priority) : undefined,
    Predicate.isNotNullish(priorities) && Array.isArrayNonEmpty(priorities)
      ? sql`${schema.issues.priority} IN (SELECT value FROM json_each(${JSON.stringify(priorities)}))`
      : undefined,
  ]
}
const issueRelationConditions = function issueRelationConditions(options: IssueListOptions): (SQL | undefined)[] {
  const excluded = options.excludeTypeIds
    ?.split(',')
    .map((typeId) => typeId.trim())
    .filter(Boolean)
  return [
    isNonEmptyText(options.projectId) ? eq(schema.issues.projectId, options.projectId) : undefined,
    isNonEmptyText(options.assignee) ? eq(schema.issues.assigneeId, options.assignee) : undefined,
    isNonEmptyText(options.parentId) ? eq(schema.issues.parentId, options.parentId) : undefined,
    options.noParent === true ? isNull(schema.issues.parentId) : undefined,
    isNonEmptyText(options.typeId) ? eq(schema.issues.typeId, options.typeId) : undefined,
    Predicate.isNotNullish(excluded) && Array.isArrayNonEmpty(excluded)
      ? or(
          isNull(schema.issues.typeId),
          sql`${schema.issues.typeId} NOT IN (SELECT value FROM json_each(${JSON.stringify(excluded)}))`,
        )
      : undefined,
    isNonEmptyText(options.sprintId) ? eq(schema.issues.sprintId, options.sprintId) : undefined,
  ]
}
// A zero date bound (including an empty query parameter coerced to zero) leaves that end open.
const issueDateRange = function issueDateRange(
  column: typeof schema.issues.completedAt | typeof schema.issues.updatedAt,
  after = 0,
  before = 0,
): (SQL | undefined)[] {
  return [
    Predicate.isTruthy(after) ? gte(column, after) : undefined,
    Predicate.isTruthy(before) ? lte(column, before) : undefined,
  ]
}

const listConditions = function listConditions(workspaceId: string, options: IssueListOptions): (SQL | undefined)[] {
  const conditions: (SQL | undefined)[] = [eq(schema.issues.workspaceId, workspaceId)]
  if (options.visibility) {
    conditions.push(options.visibility)
  }
  conditions.push(
    ...issueWorkflowConditions(options),
    ...issueRelationConditions(options),
    ...issueDateRange(schema.issues.completedAt, options.completedAfter, options.completedBefore),
    ...issueDateRange(schema.issues.updatedAt, options.updatedAfter, options.updatedBefore),
  )
  const field = options.customField
  if (field) {
    const op = field.op ?? 'eq'
    conditions.push(
      op === 'eq'
        ? sql`EXISTS (SELECT 1 FROM custom_field_values WHERE issue_id = ${schema.issues.id} AND field_id = ${field.id} AND value = ${field.value ?? ''})`
        : // oxlint-disable-next-line unicorn/prefer-number-coercion -- Numeric custom-field filters accept a decimal prefix followed by text.
          sql`EXISTS (SELECT 1 FROM custom_field_values WHERE issue_id = ${schema.issues.id} AND field_id = ${field.id} AND CAST(value AS REAL) ${sql.raw({ gt: '>', gte: '>=', lt: '<', lte: '<=' }[op])} ${Number.parseFloat(field.value ?? '0')})`,
    )
  }
  return conditions
}
export const getChildRollups = function getChildRollups(
  db: D1Database,
  workspaceId: string,
  parentIds: Readonly<string[]>,
): Effect.Effect<Record<string, ChildRollup>, DataQueryError> {
  return queryEffect('getChildRollups', async () => {
    const orm = drizzle(db, { schema })
    if (Array.isReadonlyArrayEmpty(parentIds)) {
      return {}
    }
    const rows = await orm
      .select({
        parent_id: schema.issues.parentId,
        status: schema.issues.status,
        count: sql<number>`count(*)`,
      })
      .from(schema.issues)
      .where(
        and(
          eq(schema.issues.workspaceId, workspaceId),
          sql`${schema.issues.parentId} IN (SELECT value FROM json_each(${JSON.stringify(parentIds)}))`,
        ),
      )
      .groupBy(schema.issues.parentId, schema.issues.status)
    const grouped: Record<string, { status: string; count: number }[]> = {}
    Iterable.forEach(rows, (row) => {
      if (isNonEmptyText(row.parent_id)) {
        ;(grouped[row.parent_id] ??= []).push(row)
      }
    })
    return Object.fromEntries(parentIds.map((id) => [id, computeChildRollup(grouped[id] ?? [])]))
  })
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
      rollup: rollups[issueId] ?? computeChildRollup([]),
      customFields: fields[issueId] ?? [],
    }
  })
}
export const listIssues = function listIssues(
  db: D1Database,
  workspaceId: string,
  options: IssueListOptions,
): Effect.Effect<IssuePage, DataQueryError> {
  return Effect.gen(function* () {
    const page = yield* queryEffect('listIssues', async () => {
      const orm = drizzle(db, { schema })
      const conditions = listConditions(workspaceId, options)
      const { cursor } = options
      const pageConditions = cursor
        ? [
            ...conditions,
            Predicate.isNullish(cursor.id)
              ? sql`${schema.issues.createdAt} < ${cursor.createdAt}`
              : sql`(${schema.issues.createdAt} < ${cursor.createdAt} OR (${schema.issues.createdAt} = ${cursor.createdAt} AND ${schema.issues.id} < ${cursor.id}))`,
          ]
        : conditions
      // oxlint-disable-next-line unicorn/no-null -- Issue pagination returns nullable total and nextCursor fields.
      const total = cursor ? null : await orm.$count(schema.issues, and(...conditions))
      const rows = await orm
        .select({ ...issueColumns, assignee_name: schema.users.name })
        .from(schema.issues)
        .leftJoin(schema.users, eq(schema.issues.assigneeId, schema.users.id))
        .leftJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
        .leftJoin(schema.taskTypes, eq(schema.issues.typeId, schema.taskTypes.id))
        .leftJoin(schema.taskStatuses, eq(schema.issues.statusId, schema.taskStatuses.id))
        .where(and(...pageConditions))
        .orderBy(desc(schema.issues.createdAt), desc(schema.issues.id))
        .limit(options.limit + NEXT_PAGE_LOOKAHEAD_ROWS)
      const hasMore = rows.length > options.limit
      const items = hasMore ? rows.toSpliced(options.limit) : rows
      const last = Array.isReadonlyArrayNonEmpty(items) ? Array.lastNonEmpty(items) : undefined
      // oxlint-disable-next-line unicorn/no-null -- Issue pagination returns nullable total and nextCursor fields.
      return { items, total, nextCursor: hasMore && last ? `${last.created_at}:${last.id}` : null }
    })
    const ids = page.items.map((item) => item.id)
    const fields = yield* batchLoadCustomFields(db, workspaceId, ids)
    const rollups = options.includeRollups === true && (yield* getChildRollups(db, workspaceId, ids))
    const items: IssueListRow[] = page.items.map(({ body, ...row }) => ({
      ...row,
      ...(options.includeBody === true ? { body } : {}),
      customFields: fields[row.id] ?? [],
      ...(rollups === false ? {} : { rollup: rollups[row.id] ?? computeChildRollup([]) }),
    }))
    return { items, total: page.total, nextCursor: page.nextCursor } satisfies IssuePage
  })
}
export interface IssueBatchOptions {
  visibility?: SQL
  refs?: Readonly<string[]>
  ids?: Readonly<string[]>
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
    const selection = yield* queryEffect('getIssuesBatch', async () => {
      const refs = options.refs ?? []
      const orm = drizzle(db, { schema })
      const requestedRefs = refs.map((ref) => parseBatchRef(ref))
      const resolved = Array.isArrayNonEmpty(requestedRefs)
        ? await orm
            .select({
              id: schema.issues.id,
              number: schema.issues.number,
              key: schema.projects.key,
            })
            .from(schema.issues)
            .innerJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
            .where(
              and(
                eq(schema.issues.workspaceId, workspaceId),
                sql`(${schema.projects.key}, ${schema.issues.number}) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(${JSON.stringify(requestedRefs)}))`,
              ),
            )
        : []
      const idsByRef = new Map(resolved.map(({ key, number, id }) => [`${key}-${number}`, id]))
      const order = requestedRefs.map(([key, number], index) => ({
        requested: refs[index],
        id: idsByRef.get(`${key}-${number}`),
      }))
      Iterable.forEach(options.ids ?? [], (id) => {
        order.push({ requested: id, id })
      })
      const ids = [...new Set(order.flatMap(({ id }) => (Predicate.isNullish(id) || String.isEmpty(id) ? [] : [id])))]
      const rows = await selectInChunks(orm, ids, (chunk) =>
        issueSelect(db).where(
          and(eq(schema.issues.workspaceId, workspaceId), inArray(schema.issues.id, chunk), options.visibility),
        ),
      )
      return { order, rows }
    })
    const fields = yield* batchLoadCustomFields(
      db,
      workspaceId,
      selection.rows.map((row) => row.id),
    )
    const rowsById = new Map(
      selection.rows.map(({ body, ...row }) => [
        row.id,
        { ...row, ...(options.includeBody === true ? { body } : {}), customFields: fields[row.id] ?? [] },
      ]),
    )
    const items: IssueBatchItem[] = []
    const missing: string[] = []
    const seen = new Set<string>()
    Iterable.forEach(selection.order, (entry) => {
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

export interface IssueSearchOptions {
  visibility?: IssueSearchVisibility
  review?: ReviewFilter
  query: string
  limit: number
  projectId?: string
}
export interface IssueSearchRow {
  id: string
  number: number
  title: string
  status: string
  priority: string
  project_id: string | null
  project_key: string | null
  project_name: string | null
}
export interface IssueSearchVisibility {
  sql: string
  params: unknown[]
}
export const searchIssues = function searchIssues(
  db: D1Database,
  workspaceId: string,
  options: IssueSearchOptions,
): Effect.Effect<IssueSearchRow[], DataQueryError> {
  return queryEffect('searchIssues', async (): Promise<IssueSearchRow[]> => {
    const query = options.query
      .trim()
      .split(/\s+/u)
      .filter((token) => Boolean(token) && /\w/u.test(token))
      .map((token) => `"${token.replaceAll('"', '""')}"`)
      .join(' ')
    if (!query) {
      return []
    }
    const clauses = [
      `SELECT i.id, i.number, i.title, i.status, i.priority, p.id as project_id, p.key as project_key, p.name as project_name FROM issues_fts JOIN issues i ON i.id = issues_fts.issue_id LEFT JOIN projects p ON p.id = i.project_id WHERE issues_fts MATCH ? AND issues_fts.workspace_id = ?`,
    ]
    const params: unknown[] = [query, workspaceId]
    if (isNonEmptyText(options.projectId)) {
      clauses.push('AND i.project_id = ?')
      params.push(options.projectId)
    }
    const { visibility } = options
    if (visibility) {
      clauses.push(`AND ${visibility.sql}`)
      params.push(...visibility.params)
    }
    if (options.review) {
      clauses.push(`AND EXISTS (SELECT 1 FROM attachments review_attachment
        WHERE review_attachment.entity_id = i.id AND review_attachment.workspace_id = i.workspace_id
          AND review_attachment.workspace_id = ? AND review_attachment.entity_type = 'issue'
          AND review_attachment.kind IN ('file', 'url') AND ${
            options.review === 'active'
              ? "review_attachment.review_status IN ('fixing', 'in_review', 'changes_requested')"
              : 'review_attachment.review_status = ?'
          })`)
      params.push(workspaceId)
      if (options.review !== 'active') {
        params.push(options.review)
      }
    }
    clauses.push('ORDER BY bm25(issues_fts) LIMIT ?')
    params.push(options.limit)
    const result = await db
      .prepare(clauses.join(' '))
      .bind(...params)
      .all<IssueSearchRow>()
    return result.results
  })
}
