'use client'
import type { JSX } from 'react'

import type { Attachment, Comment, Issue, IssueLink, Member, Status, TaskType } from '#contracts/web-schemas/issues.ts'
import { IssueDetail } from '@/features/issues/components/issue-detail.tsx'
import type { RequestScope } from '@/server/request-context.ts'

import { SelectionRequired } from './shared.tsx'

export type IssueDetailInitialData = Readonly<{
  issue: Issue
  comments: Readonly<Comment[]>
  links: Readonly<IssueLink[]>
  attachments: Readonly<Attachment[]>
  statuses: Readonly<Status[]>
  taskTypes: Readonly<TaskType[]>
  members: Readonly<Member[]>
  parent: Issue | null
  children: Readonly<Issue[]>
  currentUserId: string
  reviewTargetsFocused?: boolean
}>
export const IssueDetailPage = ({
  scope,
  workspaceSlug,
  initialData,
}: {
  scope: RequestScope
  workspaceSlug: string
  initialData: IssueDetailInitialData | null
}): JSX.Element => {
  if (!initialData) {
    return <SelectionRequired scope={scope} label='Issue' />
  }
  return (
    <IssueDetail
      key={`${scope.user.id}:${workspaceSlug}:${initialData.issue.id}`}
      workspaceSlug={workspaceSlug}
      initialData={initialData}
    />
  )
}
