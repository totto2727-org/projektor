import { Predicate } from 'effect'
import type { Effect } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import type { ReviewFilter } from '#contracts/review-targets.ts'

import { queryEffect } from './errors.ts'
import type { DataQueryError } from './errors.ts'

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
  project_id?: string
  project_key?: string
  project_name?: string
}
type IssueSearchDbRow = Omit<IssueSearchRow, 'project_id' | 'project_key' | 'project_name'> & {
  project_id: string | null
  project_key: string | null
  project_name: string | null
}

const issueSearchRow = function issueSearchRow({
  project_id,
  project_key,
  project_name,
  ...row
}: IssueSearchDbRow): IssueSearchRow {
  return {
    ...row,
    ...(Predicate.isNotNullish(project_id) ? { project_id } : undefined),
    ...(Predicate.isNotNullish(project_key) ? { project_key } : undefined),
    ...(Predicate.isNotNullish(project_name) ? { project_name } : undefined),
  }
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
    if (options.visibility) {
      clauses.push(`AND ${options.visibility.sql}`)
      params.push(...options.visibility.params)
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
      .all<IssueSearchDbRow>()
    return result.results.map((row) => issueSearchRow(row))
  })
}
