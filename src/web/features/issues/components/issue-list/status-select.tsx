'use client'
import { Array } from 'effect'
import { useMemo } from 'react'
import type { JSX } from 'react'

import { Select } from '@/components/ui/select.tsx'
import { issueStatusStyles } from '@/features/issues/components/board-utils.ts'
import type { Issue, TaskStatus } from '@/features/issues/components/board-utils.ts'
import { formatIssueRef } from '@/features/issues/lib/issue-ref.ts'

import { statusBadge } from './issue-render-helpers.tsx'

export const StatusSelect = ({
  issue,
  statuses,
  busy,
  onChange,
}: {
  issue: Issue
  statuses: TaskStatus[]
  busy: boolean
  onChange: (value: string) => void
}): JSX.Element => {
  const options = useMemo(() => statuses.map(({ id, name }) => ({ label: name, value: id })), [statuses])
  if (Array.isArrayEmpty(statuses)) {
    return statusBadge(issue)
  }
  return (
    <Select
      ariaLabel={`Change status for issue ${formatIssueRef(issue.project_key, issue.number)}`}
      value={issue.status_id ?? ''}
      disabled={busy}
      onChange={onChange}
      options={options}
      buttonStyle={issueStatusStyles(issue.status_category).button}
    />
  )
}
