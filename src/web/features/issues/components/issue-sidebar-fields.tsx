'use client'

import { Array } from 'effect'
import { useMemo } from 'react'
import type { CSSProperties, JSX, ReactNode } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { Select } from '@/components/ui/select.tsx'
import { PRIORITY_OPTIONS } from '@/features/issues/utils/issue-utils.ts'

import { issueStatusStyles } from './board-utils.ts'
import type { IssueData, Member, TaskStatus, TaskType } from './issue-detail-helpers.ts'
import { formatDate, PRIORITY_COLORS } from './issue-detail-helpers.ts'
import { PointsField } from './issue-inline-editors.tsx'

const PRIORITY_BUTTON_STYLES: Record<string, CSSProperties> = Object.fromEntries(
  Object.entries(PRIORITY_COLORS).map(([priority, colors]) => [
    priority,
    {
      color: colors.text,
      background: colors.bg,
      fontWeight: 500,
      borderColor: 'transparent',
    },
  ]),
)

const INHERITED_PRIORITY_BUTTON_STYLE: CSSProperties = {
  color: undefined,
  background: undefined,
  fontWeight: 500,
  borderColor: 'transparent',
}

const priorityButtonStyleFor = function priorityButtonStyleFor(priority: string): CSSProperties {
  if (Object.hasOwn(PRIORITY_BUTTON_STYLES, priority)) {
    return PRIORITY_BUTTON_STYLES[priority]
  }
  if (priority in PRIORITY_COLORS) {
    return INHERITED_PRIORITY_BUTTON_STYLE
  }
  return PRIORITY_BUTTON_STYLES.none
}

const SidebarField = ({ label, children }: { label: string; children: ReactNode }): JSX.Element => (
  <div className='flex items-start gap-2 py-2'>
    <span className='text-[0.7rem] font-medium uppercase tracking-wider text-text-muted w-[4.5rem] shrink-0 pt-[0.2rem]'>
      {label}
    </span>
    <div className='flex-1 min-w-0'>{children}</div>
  </div>
)

const StatusField = ({
  issue,
  statuses,
  updatingStatus,
  changeStatus,
}: {
  issue: IssueData
  statuses: Readonly<TaskStatus[]>
  updatingStatus: boolean
  changeStatus: (statusId: string) => void
}): JSX.Element => {
  const statusOptions = useMemo(() => statuses.map(({ id, name }) => ({ label: name, value: id })), [statuses])
  if (Array.isReadonlyArrayNonEmpty(statuses)) {
    return (
      <Select
        ariaLabel='Change status'
        value={issue.status_id ?? ''}
        disabled={updatingStatus}
        onChange={changeStatus}
        options={statusOptions}
        buttonStyle={issueStatusStyles(issue.status_category).button}
      />
    )
  }
  if (isNonEmptyText(issue.status_name)) {
    return (
      <span className='text-sm font-medium' style={issueStatusStyles(issue.status_category).label}>
        {issue.status_name}
      </span>
    )
  }
  return <span className='text-sm text-text-muted'>—</span>
}

const TypeField = ({
  issue,
  taskTypes,
  updatingType,
  typeChangeError,
  changeType,
}: {
  issue: IssueData
  taskTypes: Readonly<TaskType[]>
  updatingType: boolean
  typeChangeError: string | null | undefined
  changeType: (typeId: string) => void
}): JSX.Element => {
  const typeOptions = useMemo(
    () => [{ label: 'No type', value: '' }, ...taskTypes.map(({ id, name }) => ({ label: name, value: id }))],
    [taskTypes],
  )
  if (Array.isReadonlyArrayNonEmpty(taskTypes)) {
    return (
      <>
        <Select
          ariaLabel='Change type'
          value={issue.type_id ?? ''}
          disabled={updatingType}
          onChange={changeType}
          options={typeOptions}
        />
        {/* PROJ-602: without this, a rejected type change (e.g. demoting an epic
					that still has children) reverts the dropdown with zero explanation. */}
        {isNonEmptyText(typeChangeError) && (
          <p role='alert' className='text-danger-text text-xs mt-1'>
            {typeChangeError}
          </p>
        )}
      </>
    )
  }
  if (isNonEmptyText(issue.type_name)) {
    return <span className='text-sm text-text-base'>{issue.type_name}</span>
  }
  return <span className='text-sm text-text-muted'>—</span>
}

const renderPriorityField = function renderPriorityField(
  priority: IssueData['priority'],
  updatingPriority: boolean,
  changePriority: (priority: string) => void,
): JSX.Element {
  return (
    <SidebarField label='Priority'>
      <Select
        ariaLabel='Change priority'
        value={priority}
        disabled={updatingPriority}
        capitalize
        onChange={changePriority}
        options={PRIORITY_OPTIONS}
        buttonStyle={priorityButtonStyleFor(priority)}
      />
    </SidebarField>
  )
}

export const SidebarPanel = ({
  issue,
  issueId,
  workspaceSlug,
  statuses,
  taskTypes,
  members,
  updatingStatus,
  updatingPriority,
  updatingAssignee,
  updatingType,
  typeChangeError,
  changeStatus,
  changePriority,
  changeAssignee,
  changeType,
}: {
  issue: IssueData
  issueId: string
  workspaceSlug?: string
  statuses: Readonly<TaskStatus[]>
  taskTypes: Readonly<TaskType[]>
  members: Readonly<Member[]>
  updatingStatus: boolean
  updatingPriority: boolean
  updatingAssignee: boolean
  updatingType: boolean
  typeChangeError: string | null | undefined
  changeStatus: (statusId: string) => void
  changePriority: (priority: string) => void
  changeAssignee: (assigneeId: string) => void
  changeType: (typeId: string) => void
}): JSX.Element => {
  const memberOptions = useMemo(
    () => [
      { label: 'Unassigned', value: '' },
      ...members.map((member) => ({ value: member.id, label: member.name ?? member.email })),
    ],
    [members],
  )
  const storyPointsField = issue.customFields.find((field) => field.key === 'story_points')

  const renderAssigneeField = (): JSX.Element => (
    <SidebarField label='Assignee'>
      {Array.isReadonlyArrayNonEmpty(members) ? (
        <Select
          ariaLabel='Change assignee'
          value={issue.assignee_id ?? ''}
          disabled={updatingAssignee}
          onChange={changeAssignee}
          options={memberOptions}
        />
      ) : (
        <span className='text-sm text-text-base'>{issue.assignee_name ?? '—'}</span>
      )}
    </SidebarField>
  )
  const renderProjectIdentity = (): JSX.Element => (
    <span className='text-sm text-text-base'>
      {issue.project_name}
      {isNonEmptyText(issue.project_key) && <span className='text-text-muted'> ({issue.project_key})</span>}
    </span>
  )
  const renderSidebarFields = (): JSX.Element => (
    <div className='rounded-lg border border-border bg-surface px-4 py-2 divide-y divide-border'>
      <SidebarField label='Status'>
        <StatusField issue={issue} statuses={statuses} updatingStatus={updatingStatus} changeStatus={changeStatus} />
      </SidebarField>

      <SidebarField label='Type'>
        <TypeField
          issue={issue}
          taskTypes={taskTypes}
          updatingType={updatingType}
          typeChangeError={typeChangeError}
          changeType={changeType}
        />
      </SidebarField>

      {renderPriorityField(issue.priority, updatingPriority, changePriority)}

      {renderAssigneeField()}

      <SidebarField label='Points'>
        <PointsField issueId={issueId} workspaceSlug={workspaceSlug} storyPointsValue={storyPointsField?.value ?? ''} />
      </SidebarField>

      {isNonEmptyText(issue.project_name) && <SidebarField label='Project'>{renderProjectIdentity()}</SidebarField>}

      <SidebarField label='Created'>
        <span className='text-sm text-text-base'>{formatDate(issue.created_at)}</span>
      </SidebarField>

      <SidebarField label='Updated'>
        <span className='text-sm text-text-base'>{formatDate(issue.updated_at)}</span>
      </SidebarField>
    </div>
  )
  return <div className='w-[240px] shrink-0 max-sm:w-full sticky top-4 self-start'>{renderSidebarFields()}</div>
}
