'use client'
import { Array } from 'effect'
import type { JSX } from 'react'

import { Select } from '@/components/ui/select.tsx'
import { issueStatusStyles } from '@/features/issues/components/board-utils.ts'
import type { Issue, TaskStatus } from '@/features/issues/components/board-utils.ts'
import { formatIssueRef } from '@/features/issues/lib/issue-ref.ts'

import { statusBadge } from './issue-render-helpers.tsx'

interface StatusOption {
  label: string
  value: string
}

const statusOptionsByStatuses = new WeakMap<TaskStatus[], StatusOption[]>()

const statusOptionsFor = (statuses: TaskStatus[]): StatusOption[] => {
  const cached = statusOptionsByStatuses.get(statuses)
  if (
    cached &&
    cached.length === statuses.length &&
    statuses.every((status, index) => cached[index]?.label === status.name && cached[index]?.value === status.id)
  ) {
    return cached
  }
  const options = statuses.map(({ id, name }) => ({ label: name, value: id }))
  statusOptionsByStatuses.set(statuses, options)
  return options
}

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
  if (Array.isArrayEmpty(statuses)) {
    return statusBadge(issue)
  }
  return (
    <Select
      ariaLabel={`Change status for issue ${formatIssueRef(issue.project_key, issue.number)}`}
      value={issue.status_id ?? ''}
      disabled={busy}
      onChange={onChange}
      options={statusOptionsFor(statuses)}
      buttonStyle={issueStatusStyles(issue.status_category).button}
    />
  )
}
