'use client'
import { useCallback } from 'react'
import type { JSX } from 'react'

import type { Issue } from '@/features/issues/components/board-utils.ts'
import { ReviewTargetsSummary } from '@/features/issues/components/review-targets-summary.tsx'
import { formatIssueRef } from '@/features/issues/lib/issue-ref.ts'
import { issueUrl } from '@/features/issues/utils/issue-url.ts'

import { IssueSelectionControl } from './bulk-actions.tsx'
import { statusBadge } from './issue-render-helpers.tsx'
import { PrioritySelect } from './priority-select.tsx'

type MobileCardsProps = Readonly<{
  issues: Readonly<Issue[]>
  updatingPriorityId: string | undefined
  changePriority: (issueId: string, priority: string) => void
}>

const MobileIssueCard = ({
  issue,
  busy,
  changePriority,
}: {
  issue: Issue
  busy: boolean
  changePriority: MobileCardsProps['changePriority']
}): JSX.Element => {
  const selectPriority = useCallback(
    (value: string) => {
      changePriority(issue.id, value)
    },
    [changePriority, issue.id],
  )
  return (
    <div className='py-3 px-4 border border-border rounded-md bg-surface'>
      <IssueSelectionControl issue={issue} />
      <a
        href={issueUrl(issue, issue.workspaceSlug)}
        className='inline-block font-mono text-[0.8rem] text-text-muted no-underline hover:underline focus:underline mb-1'
      >
        {formatIssueRef(issue.project_key, issue.number)}
      </a>
      <a href={issueUrl(issue, issue.workspaceSlug)} className='no-underline'>
        <div className='text-[0.9rem] text-text-base font-medium mb-2'>{issue.title}</div>
      </a>
      <ReviewTargetsSummary issue={issue} />
      <div className='flex gap-[0.375rem] flex-wrap'>
        <PrioritySelect issue={issue} busy={busy} onChange={selectPriority} />
        {statusBadge(issue)}
      </div>
    </div>
  )
}

export const MobileCards = ({ issues, updatingPriorityId, changePriority }: MobileCardsProps): JSX.Element => (
  <div className='hidden max-sm:flex max-sm:flex-col max-sm:gap-3'>
    {issues.map((issue) => (
      <MobileIssueCard
        key={issue.id}
        issue={issue}
        busy={updatingPriorityId === issue.id}
        changePriority={changePriority}
      />
    ))}
  </div>
)
