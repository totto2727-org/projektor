'use client'

import { Array, Predicate, Schema } from 'effect'
import { useState } from 'react'
import type { JSX, ReactNode } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { Select } from '@/components/ui/select.tsx'
import { updateIssue } from '@/features/issues/actions.ts'
import { PointsText, useIssueForm } from '@/features/issues/forms.ts'
import { parseStoryPoints } from '@/features/issues/lib/story-points.ts'
import { PRIORITY_OPTIONS } from '@/features/issues/utils/issue-utils.ts'

import { issueStatusStyles } from './board-utils.ts'
import type { IssueData, Member, TaskStatus, TaskType } from './issue-detail-helpers.ts'
import { formatDate, PRIORITY_COLORS } from './issue-detail-helpers.ts'
import { PencilIcon } from './issue-detail-ui.tsx'
import { useInlineEditor } from './use-issue-editor-trigger.ts'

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
  if (Array.isReadonlyArrayNonEmpty(statuses)) {
    return (
      <Select
        ariaLabel='Change status'
        value={issue.status_id ?? ''}
        disabled={updatingStatus}
        onChange={changeStatus}
        options={statuses.map(({ id, name }) => ({ label: name, value: id }))}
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
  if (Array.isReadonlyArrayNonEmpty(taskTypes)) {
    return (
      <>
        <Select
          ariaLabel='Change type'
          value={issue.type_id ?? ''}
          disabled={updatingType}
          onChange={changeType}
          options={[{ label: 'No type', value: '' }, ...taskTypes.map(({ id, name }) => ({ label: name, value: id }))]}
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

const PointsFormSchema = Schema.Struct({ points: PointsText })

const PointsField = ({
  issueId,
  workspaceSlug,
  storyPointsValue,
}: {
  issueId: string
  workspaceSlug?: string
  storyPointsValue: string
}): JSX.Element => {
  const [editingPoints, setEditingPoints, restoreTrigger] = useInlineEditor()
  const pointsForm = useIssueForm({ points: '' }, PointsFormSchema)
  const [pointsValue, setPointsValue] = pointsForm.field('points')
  const [savingPoints, setSavingPoints] = useState(false)

  const startEditPoints = function startEditPoints(): void {
    setPointsValue(storyPointsValue)
    setEditingPoints(true)
  }

  const savePoints = async function savePoints(): Promise<void> {
    if (!(await pointsForm.validate())) {
      return
    }
    const parsed = parseStoryPoints(pointsValue)
    setSavingPoints(true)
    try {
      unwrapResult(
        await updateIssue({
          workspaceSlug,
          issueId,
          patch: { customFields: { story_points: Predicate.isNullish(parsed) ? parsed : globalThis.String(parsed) } },
        }),
      )
    } catch {
      // Keep the canonical display on failure. Unsaved editing values are local form state.
    }
    setSavingPoints(false)
    setEditingPoints(false)
  }

  if (editingPoints) {
    return (
      <span className='inline-flex items-center gap-1'>
        <input
          type='number'
          value={pointsValue}
          onInput={(event) => {
            setPointsValue(event.currentTarget.value)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              void savePoints()
            }
            if (event.key === 'Escape') {
              setEditingPoints(false)
            }
          }}
          onBlur={asyncEventHandler(savePoints)}
          disabled={savingPoints}
          aria-label='Story points'
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- Keyboard activation replaces the trigger with this field.
          autoFocus
          className='w-16 px-[0.375rem] py-[0.125rem] border border-border rounded text-[0.8rem]
						text-center bg-bg text-text-base'
        />
        <span className='text-xs text-text-muted'>pts</span>
      </span>
    )
  }

  return (
    <button
      type='button'
      ref={restoreTrigger}
      onClick={startEditPoints}
      title='Edit story points'
      className='inline-flex items-center gap-1.5 text-sm text-text-base hover:text-accent
				transition-colors cursor-pointer bg-transparent border-none p-0 text-left'
    >
      <span>{storyPointsValue ? `${storyPointsValue} pts` : '—'}</span>
      <span className='text-text-muted'>
        <PencilIcon />
      </span>
    </button>
  )
}

const renderPriorityField = function renderPriorityField(
  priority: IssueData['priority'],
  updatingPriority: boolean,
  changePriority: (priority: string) => void,
): JSX.Element {
  const priorityStyle = PRIORITY_COLORS[priority] ?? PRIORITY_COLORS.none
  return (
    <SidebarField label='Priority'>
      <Select
        ariaLabel='Change priority'
        value={priority}
        disabled={updatingPriority}
        capitalize
        onChange={changePriority}
        options={PRIORITY_OPTIONS}
        buttonStyle={{
          color: priorityStyle.text,
          background: priorityStyle.bg,
          fontWeight: 500,
          borderColor: 'transparent',
        }}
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
  const storyPointsField = issue.customFields.find((field) => field.key === 'story_points')

  const renderAssigneeField = (): JSX.Element => (
    <SidebarField label='Assignee'>
      {Array.isReadonlyArrayNonEmpty(members) ? (
        <Select
          ariaLabel='Change assignee'
          value={issue.assignee_id ?? ''}
          disabled={updatingAssignee}
          onChange={changeAssignee}
          options={[
            { label: 'Unassigned', value: '' },
            ...members.map((member) => ({ value: member.id, label: member.name ?? member.email })),
          ]}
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
