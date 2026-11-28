'use client'
import { Predicate, String, Array } from 'effect'
import { useState } from 'react'
import type { JSX } from 'react'

import { hasMultipleItems } from '#contracts/item-count.ts'
import { functionErrorMessageOr, unwrapResult } from '@/client/functions.ts'
import { updateIssue } from '@/features/issues/actions.ts'
import { formatIssueRef } from '@/features/issues/lib/issue-ref.ts'
import { issueUrl } from '@/features/issues/utils/issue-url.ts'
import type { IssueDetailInitialData } from '@/features/issues/views/issue-detail-page.tsx'

import type { Attachment, Comment, IssueData, IssueLink, Member, TaskStatus, TaskType } from './issue-detail-helpers.ts'
import {
  AttachmentsSection,
  BodySection,
  ChildIssuesSection,
  CommentsSection,
  ParentBadge,
  RefChip,
  RelationsSection,
  ShareButton,
  SidebarPanel,
  TitleSection,
} from './issue-detail-parts.tsx'
import { ReviewTargetsSection } from './review-targets-section.tsx'

interface IssueMutations {
  updatingStatus: boolean
  updatingPriority: boolean
  updatingAssignee: boolean
  updatingType: boolean
  typeChangeError: string | undefined
  mutationError: string | undefined
  changeStatus: (statusId: string) => Promise<void>
  changePriority: (priority: string) => Promise<void>
  changeAssignee: (assigneeId: string) => Promise<void>
  changeType: (typeId: string) => Promise<void>
}

const useIssueMutations = function useIssueMutations(issueId: string, workspaceSlug: string): IssueMutations {
  const [updatingStatus, setUpdatingStatus] = useState(false)
  const [updatingPriority, setUpdatingPriority] = useState(false)
  const [updatingAssignee, setUpdatingAssignee] = useState(false)
  const [updatingType, setUpdatingType] = useState(false)
  const [typeChangeError, setTypeChangeError] = useState<string>()
  const [mutationError, setMutationError] = useState<string>()

  const changeStatus = async function changeStatus(statusId: string): Promise<void> {
    setUpdatingStatus(true)
    setMutationError(undefined)
    try {
      unwrapResult(await updateIssue({ workspaceSlug, issueId, patch: { statusId } }))
    } catch (error) {
      setMutationError(`Status update failed: ${globalThis.String(error)}`)
    }
    setUpdatingStatus(false)
  }
  const changePriority = async function changePriority(priority: string): Promise<void> {
    setUpdatingPriority(true)
    setMutationError(undefined)
    try {
      unwrapResult(await updateIssue({ workspaceSlug, issueId, patch: { priority } }))
    } catch (error) {
      setMutationError(`Priority update failed: ${globalThis.String(error)}`)
    }
    setUpdatingPriority(false)
  }
  const changeType = async function changeType(typeId: string): Promise<void> {
    setUpdatingType(true)
    setTypeChangeError(undefined)
    try {
      // oxlint-disable-next-line unicorn/no-null -- An empty type selection explicitly clears the issue type.
      unwrapResult(await updateIssue({ workspaceSlug, issueId, patch: { typeId: typeId || null } }))
    } catch (error) {
      setTypeChangeError(functionErrorMessageOr(error, globalThis.String))
    }
    setUpdatingType(false)
  }
  const changeAssignee = async function changeAssignee(assigneeId: string): Promise<void> {
    setUpdatingAssignee(true)
    setMutationError(undefined)
    try {
      // oxlint-disable-next-line unicorn/no-null -- An empty assignee selection explicitly clears the issue assignee.
      unwrapResult(await updateIssue({ workspaceSlug, issueId, patch: { assigneeId: assigneeId || null } }))
    } catch (error) {
      setMutationError(`Assignee update failed: ${globalThis.String(error)}`)
    }
    setUpdatingAssignee(false)
  }
  return {
    updatingStatus,
    updatingPriority,
    updatingAssignee,
    updatingType,
    typeChangeError,
    mutationError,
    changeStatus,
    changePriority,
    changeAssignee,
    changeType,
  }
}

const IssueBreadcrumb = ({ issue, backHref }: { issue: IssueData; backHref: string | null }): JSX.Element => (
  <nav className='text-sm text-text-muted mb-5'>
    {issue.type_key === 'epic' ? (
      <a href={backHref ?? '/epics'} className='text-text-muted no-underline'>
        ← Epics
      </a>
    ) : (
      <a
        href={backHref ?? `/issues${String.isNonEmpty(issue.project_key ?? '') ? `?project=${issue.project_key}` : ''}`}
        className='text-text-muted no-underline'
      >
        ← Issues
      </a>
    )}
  </nav>
)

type IssueDetailViewProps = Readonly<{
  issue: IssueData
  issueId: string
  workspaceSlug: string
  reviewTargetsFocused: boolean
  backHref: string | null
  issueRef: string
  copyUrl: string
  parentEpic: IssueData | null
  childIssues: Readonly<IssueData[]>
  links: Readonly<IssueLink[]>
  attachments: Readonly<Attachment[]>
  comments: Readonly<Comment[]>
  currentUserId: string | null
  statuses: Readonly<TaskStatus[]>
  taskTypes: Readonly<TaskType[]>
  members: Readonly<Member[]>
  mutations: {
    updatingStatus: boolean
    updatingPriority: boolean
    updatingAssignee: boolean
    updatingType: boolean
    typeChangeError: string | undefined
    changeStatus: (statusId: string) => void
    changePriority: (priority: string) => void
    changeAssignee: (assigneeId: string) => void
    changeType: (typeId: string) => void
  }
}>

const renderIssueBadges = (props: IssueDetailViewProps): JSX.Element => (
  <div className='flex items-center gap-2 mb-3 flex-wrap'>
    <RefChip issueRef={props.issueRef} copyUrl={props.copyUrl} />
    <ShareButton issueId={props.issueId} workspaceSlug={props.workspaceSlug} />
    {String.isNonEmpty(props.issue.type_name ?? '') && (
      <span
        className='inline-flex items-center px-2 py-[0.125rem] rounded bg-surface border
								border-border text-xs font-medium text-text-muted'
      >
        {props.issue.type_name}
      </span>
    )}
    <ParentBadge parentEpic={props.parentEpic} />
  </div>
)

const renderIssueMainColumn = (props: IssueDetailViewProps): JSX.Element => (
  <div className='flex-1 min-w-0 max-sm:w-full'>
    <BodySection
      issue={props.issue}
      issueId={props.issueId}
      workspaceSlug={props.workspaceSlug}
      currentUserId={props.currentUserId}
    />

    <ChildIssuesSection issue={props.issue} childIssues={props.childIssues} />
    <RelationsSection issueId={props.issueId} workspaceSlug={props.workspaceSlug} links={props.links} />
    <ReviewTargetsSection
      attachments={props.attachments}
      workspaceSlug={props.workspaceSlug}
      issueId={props.issueId}
      issueHref={props.copyUrl}
    />

    <AttachmentsSection issueId={props.issueId} workspaceSlug={props.workspaceSlug} attachments={props.attachments} />
    <CommentsSection
      issueId={props.issueId}
      workspaceSlug={props.workspaceSlug}
      comments={props.comments}
      currentUserId={props.currentUserId}
    />
  </div>
)

const IssueDetailView = (props: IssueDetailViewProps): JSX.Element => {
  const { issue, issueId, workspaceSlug, mutations } = props
  const blockedByLinks = props.links.filter((entry) => entry.type === 'blocked_by')
  return (
    <article className='max-w-[900px] mx-auto'>
      <IssueBreadcrumb issue={issue} backHref={props.backHref} />

      {Array.isArrayNonEmpty(blockedByLinks) && (
        <div
          role='alert'
          className='mb-4 px-[0.875rem] py-2 bg-warning-bg border border-warning-border
						rounded-md text-sm text-text-base flex items-center gap-2'
        >
          <span>⚠</span>
          <span>
            Blocked by {blockedByLinks.length} issue
            {hasMultipleItems(blockedByLinks) ? 's' : ''}
          </span>
        </div>
      )}

      <header className='mb-6'>
        {renderIssueBadges(props)}

        <TitleSection issue={issue} issueId={issueId} workspaceSlug={workspaceSlug} />
      </header>

      {props.reviewTargetsFocused ? (
        <ReviewTargetsSection
          attachments={props.attachments}
          workspaceSlug={workspaceSlug}
          issueId={issueId}
          issueHref={props.copyUrl}
          focused
        />
      ) : (
        <div className='flex gap-8 items-start max-sm:flex-col'>
          {renderIssueMainColumn(props)}

          <SidebarPanel
            issue={issue}
            issueId={issueId}
            workspaceSlug={workspaceSlug}
            statuses={props.statuses}
            taskTypes={props.taskTypes}
            members={props.members}
            updatingStatus={mutations.updatingStatus}
            updatingPriority={mutations.updatingPriority}
            updatingAssignee={mutations.updatingAssignee}
            updatingType={mutations.updatingType}
            typeChangeError={mutations.typeChangeError}
            changeStatus={mutations.changeStatus}
            changePriority={mutations.changePriority}
            changeAssignee={mutations.changeAssignee}
            changeType={mutations.changeType}
          />
        </div>
      )}
    </article>
  )
}

export const IssueDetail = ({
  workspaceSlug,
  initialData,
}: {
  workspaceSlug: string
  initialData: IssueDetailInitialData
}): JSX.Element => {
  const { issue, attachments, comments, links, members, statuses, taskTypes } = initialData
  const issueId = initialData.issue.id
  const mutations = useIssueMutations(issueId, workspaceSlug)
  const error = mutations.mutationError
  const copyUrl = issueUrl(issue, workspaceSlug)
  const params = new URLSearchParams({ workspace: workspaceSlug })
  if (Predicate.isNotNullish(initialData.issue.project_id) && String.isNonEmpty(initialData.issue.project_id)) {
    params.set('projectId', initialData.issue.project_id)
  }
  const backHref = `${issue.type_key === 'epic' ? '/epics' : '/issues'}?${params}`
  return (
    <>
      {String.isNonEmpty(error ?? '') && (
        <p role='alert' className='text-danger-text'>
          {error}
        </p>
      )}
      <IssueDetailView
        issue={issue}
        issueId={issueId}
        workspaceSlug={workspaceSlug}
        reviewTargetsFocused={initialData.reviewTargetsFocused ?? false}
        backHref={backHref}
        issueRef={formatIssueRef(issue.project_key, issue.number)}
        copyUrl={copyUrl}
        parentEpic={initialData.parent}
        childIssues={initialData.children}
        links={links}
        attachments={attachments}
        comments={comments}
        currentUserId={initialData.currentUserId}
        statuses={statuses}
        taskTypes={taskTypes}
        members={members}
        mutations={mutations}
      />
    </>
  )
}
