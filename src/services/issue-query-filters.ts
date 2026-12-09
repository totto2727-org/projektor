import { Array, Predicate, Schema } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import type { ReviewFilter } from '#contracts/review-targets.ts'
import { AuthorKindSchema, IssuePrioritySchema, IssueStatusSchema, StatusCategorySchema } from '#db/decoders.ts'
import type { AuthorKind, IssuePriority, IssueStatus, StatusCategory } from '#db/decoders.ts'
import type { SqlPredicate } from '#db/reylo.ts'
import { SQLITE_FALSE, SQLITE_TRUE } from '#db/sqlite-boolean.ts'

const isIssueStatus = Schema.is(IssueStatusSchema)
const isIssuePriority = Schema.is(IssuePrioritySchema)
const isStatusCategory = Schema.is(StatusCategorySchema)
const isAuthorKind = Schema.is(AuthorKindSchema)

export interface IssueListOptions {
  visibility?: SqlPredicate
  review?: ReviewFilter
  status?: IssueStatus
  statusId?: string
  statusIds?: string
  category?: string
  priority?: IssuePriority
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

export interface RawIssueDbRow {
  id: string
  workspace_id: string
  project_id: string
  number: number
  title: string
  body: string
  status: string
  priority: string
  assignee_id: string | null
  labels: string
  parent_id: string | null
  type_id: string | null
  status_id: string | null
  status_category: string | null
  sprint_id: string | null
  created_by_id: string
  author_kind: string | null
  created_at: number
  updated_at: number
  completed_at: number | null
  needs_audit: number
  project_key: string | null
  project_name: string | null
  type_key: string | null
  type_name: string | null
  status_key: string | null
  status_name: string | null
}

export interface IssueRow {
  id: string
  workspace_id: string
  project_id: string
  number: number
  title: string
  body: string
  status: IssueStatus
  priority: IssuePriority
  labels: string
  created_by_id: string
  created_at: number
  updated_at: number
  needs_audit: boolean
  assignee_id?: string
  author_kind?: AuthorKind
  completed_at?: number
  parent_id?: string
  project_key?: string
  project_name?: string
  sprint_id?: string
  status_id?: string
  status_category?: StatusCategory
  status_key?: string
  status_name?: string
  type_id?: string
  type_key?: string
  type_name?: string
}

const decodeOptionalIssueFields = (
  raw: RawIssueDbRow,
): Pick<
  IssueRow,
  'assignee_id' | 'author_kind' | 'completed_at' | 'parent_id' | 'project_key' | 'project_name' | 'sprint_id'
> => ({
  ...(Predicate.isNotNullish(raw.assignee_id) ? { assignee_id: raw.assignee_id } : undefined),
  ...(Predicate.isNotNullish(raw.author_kind) && isAuthorKind(raw.author_kind)
    ? { author_kind: raw.author_kind }
    : undefined),
  ...(Predicate.isNotNullish(raw.completed_at) ? { completed_at: raw.completed_at } : undefined),
  ...(Predicate.isNotNullish(raw.parent_id) ? { parent_id: raw.parent_id } : undefined),
  ...(Predicate.isNotNullish(raw.project_key) ? { project_key: raw.project_key } : undefined),
  ...(Predicate.isNotNullish(raw.project_name) ? { project_name: raw.project_name } : undefined),
  ...(Predicate.isNotNullish(raw.sprint_id) ? { sprint_id: raw.sprint_id } : undefined),
})

const decodeOptionalTaxonomyFields = (
  raw: RawIssueDbRow,
): Pick<
  IssueRow,
  'status_id' | 'status_category' | 'status_key' | 'status_name' | 'type_id' | 'type_key' | 'type_name'
> => ({
  ...(Predicate.isNotNullish(raw.status_id) ? { status_id: raw.status_id } : undefined),
  ...(Predicate.isNotNullish(raw.status_category) && isStatusCategory(raw.status_category)
    ? { status_category: raw.status_category }
    : undefined),
  ...(Predicate.isNotNullish(raw.status_key) ? { status_key: raw.status_key } : undefined),
  ...(Predicate.isNotNullish(raw.status_name) ? { status_name: raw.status_name } : undefined),
  ...(Predicate.isNotNullish(raw.type_id) ? { type_id: raw.type_id } : undefined),
  ...(Predicate.isNotNullish(raw.type_key) ? { type_key: raw.type_key } : undefined),
  ...(Predicate.isNotNullish(raw.type_name) ? { type_name: raw.type_name } : undefined),
})

export const decodeIssueRow = function decodeIssueRow(raw: RawIssueDbRow): IssueRow {
  return {
    body: raw.body,
    created_at: raw.created_at,
    created_by_id: raw.created_by_id,
    id: raw.id,
    labels: raw.labels,
    needs_audit: Boolean(raw.needs_audit),
    number: raw.number,
    priority: isIssuePriority(raw.priority) ? raw.priority : 'none',
    project_id: raw.project_id,
    status: isIssueStatus(raw.status) ? raw.status : 'backlog',
    title: raw.title,
    updated_at: raw.updated_at,
    workspace_id: raw.workspace_id,
    ...decodeOptionalIssueFields(raw),
    ...decodeOptionalTaxonomyFields(raw),
  }
}

const splitCsv = (raw: string | undefined): string[] =>
  raw
    ?.split(',')
    .map((entry) => entry.trim())
    .filter(Boolean) ?? []

const appendReviewCondition = (clauses: string[], params: unknown[], review: IssueListOptions['review']): void => {
  if (!review) {
    return
  }
  if (review === 'active') {
    clauses.push(`EXISTS (SELECT 1 FROM attachments review_attachment
      WHERE review_attachment.entity_id = issues.id
        AND review_attachment.workspace_id = issues.workspace_id
        AND review_attachment.entity_type = 'issue' AND review_attachment.kind IN ('file', 'url')
        AND review_attachment.review_status IN ('fixing', 'in_review', 'changes_requested'))`)
    return
  }
  clauses.push(`EXISTS (SELECT 1 FROM attachments review_attachment
    WHERE review_attachment.entity_id = issues.id
      AND review_attachment.workspace_id = issues.workspace_id
      AND review_attachment.entity_type = 'issue' AND review_attachment.kind IN ('file', 'url')
      AND review_attachment.review_status = ?)`)
  params.push(review)
}

const appendWorkflowConditions = (clauses: string[], params: unknown[], options: IssueListOptions): void => {
  appendReviewCondition(clauses, params, options.review)
  if (options.status) {
    clauses.push('issues.status = ?')
    params.push(options.status)
  }
  if (isNonEmptyText(options.statusId)) {
    clauses.push('issues.status_id = ?')
    params.push(options.statusId)
  }
  const statusIds = splitCsv(options.statusIds)
  if (Array.isArrayNonEmpty(statusIds)) {
    clauses.push('issues.status_id IN (SELECT value FROM json_each(?))')
    params.push(JSON.stringify(statusIds))
  }
  if (isNonEmptyText(options.category)) {
    clauses.push('issues.status_category = ?')
    params.push(options.category)
  }
}

const appendPriorityAndAuditConditions = (clauses: string[], params: unknown[], options: IssueListOptions): void => {
  if (Predicate.isNotNullish(options.needsAudit)) {
    clauses.push('issues.needs_audit = ?')
    params.push(options.needsAudit ? SQLITE_TRUE : SQLITE_FALSE)
  }
  if (options.priority) {
    clauses.push('issues.priority = ?')
    params.push(options.priority)
  }
  const priorities = splitCsv(options.priorities)
  if (Array.isArrayNonEmpty(priorities)) {
    clauses.push('issues.priority IN (SELECT value FROM json_each(?))')
    params.push(JSON.stringify(priorities))
  }
}

const appendRelationConditions = (clauses: string[], params: unknown[], options: IssueListOptions): void => {
  if (isNonEmptyText(options.projectId)) {
    clauses.push('issues.project_id = ?')
    params.push(options.projectId)
  }
  if (isNonEmptyText(options.assignee)) {
    clauses.push('issues.assignee_id = ?')
    params.push(options.assignee)
  }
  if (isNonEmptyText(options.parentId)) {
    clauses.push('issues.parent_id = ?')
    params.push(options.parentId)
  }
  if (options.noParent === true) {
    clauses.push('issues.parent_id IS NULL')
  }
  if (isNonEmptyText(options.typeId)) {
    clauses.push('issues.type_id = ?')
    params.push(options.typeId)
  }
}

const appendTypeAndSprintConditions = (clauses: string[], params: unknown[], options: IssueListOptions): void => {
  const excluded = splitCsv(options.excludeTypeIds)
  if (Array.isArrayNonEmpty(excluded)) {
    clauses.push('(issues.type_id IS NULL OR issues.type_id NOT IN (SELECT value FROM json_each(?)))')
    params.push(JSON.stringify(excluded))
  }
  if (isNonEmptyText(options.sprintId)) {
    clauses.push('issues.sprint_id = ?')
    params.push(options.sprintId)
  }
}

const appendDateBounds = (
  clauses: string[],
  params: unknown[],
  bounds: Readonly<{ after?: number; before?: number; column: 'issues.completed_at' | 'issues.updated_at' }>,
): void => {
  if (Predicate.isTruthy(bounds.after)) {
    clauses.push(`${bounds.column} >= ?`)
    params.push(bounds.after)
  }
  if (Predicate.isTruthy(bounds.before)) {
    clauses.push(`${bounds.column} <= ?`)
    params.push(bounds.before)
  }
}

const CUSTOM_FIELD_COMPARATORS: Record<'gt' | 'gte' | 'lt' | 'lte', string> = {
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
}

const appendCustomFieldCondition = (
  clauses: string[],
  params: unknown[],
  field: IssueListOptions['customField'],
): void => {
  if (!field) {
    return
  }
  const op = field.op ?? 'eq'
  if (op === 'eq') {
    clauses.push('EXISTS (SELECT 1 FROM custom_field_values WHERE issue_id = issues.id AND field_id = ? AND value = ?)')
    params.push(field.id, field.value ?? '')
    return
  }
  const comparator = CUSTOM_FIELD_COMPARATORS[op]
  clauses.push(
    `EXISTS (SELECT 1 FROM custom_field_values WHERE issue_id = issues.id AND field_id = ? AND CAST(value AS REAL) ${comparator} ?)`,
  )
  // oxlint-disable-next-line unicorn/prefer-number-coercion -- Numeric custom-field filters accept a decimal prefix followed by text.
  params.push(field.id, Number.parseFloat(field.value ?? '0'))
}

export const buildListWhere = function buildListWhere(workspaceId: string, options: IssueListOptions): SqlPredicate {
  const clauses = ['issues.workspace_id = ?']
  const params: unknown[] = [workspaceId]
  if (options.visibility) {
    clauses.push(`(${options.visibility.sql})`)
    params.push(...options.visibility.params)
  }
  appendWorkflowConditions(clauses, params, options)
  appendPriorityAndAuditConditions(clauses, params, options)
  appendRelationConditions(clauses, params, options)
  appendTypeAndSprintConditions(clauses, params, options)
  appendDateBounds(clauses, params, {
    after: options.completedAfter,
    before: options.completedBefore,
    column: 'issues.completed_at',
  })
  appendDateBounds(clauses, params, {
    after: options.updatedAfter,
    before: options.updatedBefore,
    column: 'issues.updated_at',
  })
  appendCustomFieldCondition(clauses, params, options.customField)
  return { params, sql: clauses.join(' AND ') }
}
