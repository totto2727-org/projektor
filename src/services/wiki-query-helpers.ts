import { Array, Predicate, Schema } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import type { SqlPredicate } from '#db/reylo.ts'

export interface WikiScopeOptions {
  projectId?: string
  includeWorkspacePages?: boolean
  visibility?: SqlPredicate
}

export interface WikiListOptions extends WikiScopeOptions {
  parentId?: string
  type?: string
  status?: string
  tags?: string[]
  includeTemplates?: boolean
}

export interface WikiPageOptions extends WikiScopeOptions {
  limit: number
  offset: number
}

export interface WikiSearchOptions extends Omit<WikiPageOptions, 'visibility'> {
  ftsQuery: string
  updatedSince?: number
  type?: string
  status?: string
  tags?: string[]
  now: number
  visibilitySql?: SqlPredicate
}

interface WikiSearchRowColumns {
  id: string
  slug: string
  title: string
  project_id: string | null
  type: string | null
  tags: string[]
  status: string | null
  verified_at: number | null
  verified_by: string | null
  owners: string[]
  verify_interval: number | null
  excerpt: string
  rank: number
}

export interface RawWikiSummaryRow {
  id: string
  slug: string
  title: string
  parent_id: string | null
  project_id: string | null
  updated_at: number
  type: string | null
  tags: string | null
  status: string | null
  verified_at: number | null
  verified_by: string | null
  owners: string | null
  verify_interval: number | null
  is_template: number
}

export interface RawWikiDetailRow extends RawWikiSummaryRow {
  content: string
}

type WithoutSqlNull<Row> = {
  [Key in keyof Row]: null extends Row[Key] ? Exclude<Row[Key], null> | undefined : Row[Key]
}

export interface WikiPageSummary {
  id: string
  slug: string
  title: string
  parent_id: string | undefined
  project_id: string | undefined
  updated_at: number
  type: string | undefined
  tags: string[]
  status: string | undefined
  verified_at: number | undefined
  verified_by: string | undefined
  owners: string[]
  verify_interval: number | undefined
  is_template: boolean
}

export type WikiPageDetail = WikiPageSummary & { content: string }
export type WikiSearchResult = WithoutSqlNull<WikiSearchRowColumns>
export type WikiSearchRow = Omit<WikiSearchRowColumns, 'tags' | 'owners'> & { tags: unknown; owners: unknown }

type WikiMetadataRow = Pick<
  WikiSearchRowColumns,
  'project_id' | 'type' | 'status' | 'verified_at' | 'verified_by' | 'verify_interval'
>

const isStringList = Schema.is(Schema.mutable(Schema.Array(Schema.String)))

const decodeJsonArrayColumn = function decodeJsonArrayColumn(value: unknown): string[] {
  if (!Predicate.isString(value)) {
    return isStringList(value) ? value : []
  }
  try {
    const parsed: unknown = JSON.parse(value)
    return isStringList(parsed) ? parsed : []
  } catch {
    return []
  }
}

const wikiMetadata = (row: WikiMetadataRow): WithoutSqlNull<WikiMetadataRow> => ({
  project_id: row.project_id ?? undefined,
  status: row.status ?? undefined,
  type: row.type ?? undefined,
  verified_at: row.verified_at ?? undefined,
  verified_by: row.verified_by ?? undefined,
  verify_interval: row.verify_interval ?? undefined,
})

export const decodeWikiSummary = (row: RawWikiSummaryRow): WikiPageSummary => ({
  id: row.id,
  is_template: Boolean(row.is_template),
  owners: decodeJsonArrayColumn(row.owners),
  parent_id: row.parent_id ?? undefined,
  project_id: row.project_id ?? undefined,
  slug: row.slug,
  status: row.status ?? undefined,
  tags: decodeJsonArrayColumn(row.tags),
  title: row.title,
  type: row.type ?? undefined,
  updated_at: row.updated_at,
  verified_at: row.verified_at ?? undefined,
  verified_by: row.verified_by ?? undefined,
  verify_interval: row.verify_interval ?? undefined,
})

export const decodeWikiDetail = (row: RawWikiDetailRow): WikiPageDetail => ({
  ...decodeWikiSummary(row),
  content: row.content,
})

export const decodeWikiSearchRow = (row: WikiSearchRow): WikiSearchResult => ({
  ...row,
  ...wikiMetadata(row),
  owners: decodeJsonArrayColumn(row.owners),
  tags: decodeJsonArrayColumn(row.tags),
})

export const WIKI_SUMMARY_COLUMNS = `wiki_pages.id,
  wiki_pages.slug,
  wiki_pages.title,
  wiki_pages.parent_id,
  wiki_pages.project_id,
  wiki_pages.updated_at,
  wiki_pages.type,
  wiki_pages.tags,
  wiki_pages.status,
  wiki_pages.verified_at,
  wiki_pages.verified_by,
  wiki_pages.owners,
  wiki_pages.verify_interval,
  wiki_pages.is_template`

export const buildScopeWhere = function buildScopeWhere(
  workspaceId: string,
  opts?: WikiScopeOptions,
  trash = false,
): { clauses: string[]; params: unknown[] } {
  const clauses = [
    'wiki_pages.workspace_id = ?',
    trash ? 'wiki_pages.deleted_at IS NOT NULL' : 'wiki_pages.deleted_at IS NULL',
  ]
  const params: unknown[] = [workspaceId]
  if (isNonEmptyText(opts?.projectId)) {
    clauses.push(
      opts.includeWorkspacePages === true
        ? '(wiki_pages.project_id = ? OR wiki_pages.project_id IS NULL)'
        : 'wiki_pages.project_id = ?',
    )
    params.push(opts.projectId)
  }
  if (opts?.visibility) {
    clauses.push(`(${opts.visibility.sql})`)
    params.push(...opts.visibility.params)
  }
  return { clauses, params }
}

export const appendWikiSearchFilters = function appendWikiSearchFilters(
  clauses: string[],
  params: unknown[],
  opts: WikiSearchOptions,
): void {
  if (isNonEmptyText(opts.projectId)) {
    clauses.push(
      opts.includeWorkspacePages === true ? ' AND (p.project_id = ? OR p.project_id IS NULL)' : ' AND p.project_id = ?',
    )
    params.push(opts.projectId)
  }
  if (opts.visibilitySql) {
    clauses.push(` AND (${opts.visibilitySql.sql})`)
    params.push(...opts.visibilitySql.params)
  }
  if (Predicate.isNotNullish(opts.updatedSince)) {
    clauses.push(' AND p.updated_at >= ?')
    params.push(opts.updatedSince)
  }
  if (isNonEmptyText(opts.type)) {
    clauses.push(' AND p.type = ?')
    params.push(opts.type)
  }
  if (isNonEmptyText(opts.status)) {
    clauses.push(' AND p.status = ?')
    params.push(opts.status)
  }
  if (Predicate.isNotNullish(opts.tags) && Array.isReadonlyArrayNonEmpty(opts.tags)) {
    clauses.push(' AND EXISTS (SELECT 1 FROM json_each(p.tags) WHERE value IN (SELECT value FROM json_each(?)))')
    params.push(JSON.stringify(opts.tags))
  }
}
