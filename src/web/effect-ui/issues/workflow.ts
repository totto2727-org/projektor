import { Predicate, Schema } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { normalizeIssue } from '#contracts/web-schemas/issues.ts'
import { sortIssues } from '@/features/issues/components/board-utils.ts'
import type { SortKey } from '@/features/issues/components/board-utils.ts'

import { ISSUE_VIEWS, ISSUES_PATH } from './contract.ts'
import type { IssueView, WorkflowView } from './contract.ts'
import type { Issue, IssuePage } from './data.ts'

const sortOptions = {
  newest: { name: 'Newest first', by: 'created_at', direction: 'desc' },
  oldest: { name: 'Oldest first', by: 'created_at', direction: 'asc' },
  priority: { name: 'Priority', by: 'priority', direction: 'asc' },
  title: { name: 'Title', by: 'title', direction: 'asc' },
  number: { name: 'Issue number', by: 'number', direction: 'asc' },
  assignee: { name: 'Assignee', by: 'assignee', direction: 'asc' },
  updated: { name: 'Recently updated', by: 'updated', direction: 'desc' },
} as const satisfies Record<string, { name: string; by: SortKey; direction: 'asc' | 'desc' }>
export const WorkflowSort = Schema.Literals(['newest', 'oldest', 'priority', 'title', 'number', 'assignee', 'updated'])
export const defaultSort: typeof WorkflowSort.Type = 'newest'
const isSort = Schema.is(WorkflowSort)
export const workflowSortOptions = WorkflowSort.literals.map((value) => ({ value, label: sortOptions[value].name }))
export const parseWorkflowSort = (value: unknown): typeof WorkflowSort.Type => (isSort(value) ? value : defaultSort)
export const readIssueView = (query: URLSearchParams): IssueView => {
  const view = query.get('view')
  return view === 'board' || view === 'backlog' ? view : 'list'
}

export const viewLinks = (searchParams: URLSearchParams): { view: IssueView; href: string }[] =>
  ISSUE_VIEWS.map((view) => {
    const query = new URLSearchParams(searchParams)
    query.delete('cursor')
    if (view === 'list') {
      query.delete('view')
      query.delete('sort')
    } else {
      query.set('view', view)
    }
    return { view, href: Predicate.isTruthy(query.size) ? `${ISSUES_PATH}?${query}` : ISSUES_PATH }
  })

export const workflowLocation = (workspace: string, view: WorkflowView, project?: string): string => {
  const query = new URLSearchParams({ workspace, view })
  if (isNonEmptyText(project)) {
    query.set('project', project)
  }
  return `${ISSUES_PATH}?${query}`
}

export const orderedWorkflow = (
  issues: IssuePage['items'],
  sort: typeof WorkflowSort.Type,
): ReturnType<typeof sortIssues> => {
  const { by, direction } = sortOptions[sort]
  return sortIssues(
    issues.map((issue) => normalizeIssue(issue)),
    by,
    direction,
  )
}

export const workflowBucket = (issue: Pick<Issue, 'status_category' | 'status_key'>): string | undefined => {
  if (issue.status_category === 'todo' && issue.status_key === 'backlog') {
    return 'backlog'
  }
  // The migrated status catalog stores review in the in-progress category.
  return issue.status_key === 'in_review' ? 'in_review' : (issue.status_category ?? undefined)
}
