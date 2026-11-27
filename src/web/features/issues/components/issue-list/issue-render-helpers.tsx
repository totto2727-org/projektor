'use client'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { issueStatusStyles } from '@/features/issues/components/board-utils.ts'
import type { Issue } from '@/features/issues/components/board-utils.ts'
import { statusDisplayName } from '@/features/issues/lib/status.ts'
import { issuePriorityStyles } from '@/features/issues/utils/issue-utils.ts'

export const getStoryPoints = function getStoryPoints(issue: Issue): string | null {
  const field = (issue.customFields ?? []).find((selectedField) => selectedField.key === 'story_points')
  return field?.value ?? null
}

export const spBadge = function spBadge(pts: string | null): JSX.Element | undefined {
  if (!isNonEmptyText(pts)) {
    return undefined
  }
  return (
    <span
      className={[
        'text-[0.68rem] text-text-muted bg-surface border border-border rounded-[3px] px-[0.3rem]',
        'font-semibold whitespace-nowrap leading-[1.6]',
      ].join(' ')}
    >
      {pts} SP
    </span>
  )
}

export const priorityBadge = function priorityBadge(issue: Pick<Issue, 'priority'>): JSX.Element {
  return (
    <span
      className='inline-flex items-center px-1.5 py-0.5 rounded text-[0.7rem] font-semibold capitalize whitespace-nowrap'
      style={issuePriorityStyles(issue.priority).badge}
    >
      {issue.priority === 'none' ? '–' : issue.priority}
    </span>
  )
}

export const statusBadge = function statusBadge(issue: Issue): JSX.Element {
  return (
    <span className='font-medium text-sm' style={issueStatusStyles(issue.status_category).label}>
      {statusDisplayName(issue.status_name, issue.status_key)}
    </span>
  )
}
