'use client'

import { useForm } from '@tanstack/react-form'
import { Array, Schema } from 'effect'
import { useState } from 'react'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { Badge } from '@/components/ui/badge.tsx'
import { Button } from '@/components/ui/button.tsx'
import { useFormDefaults } from '@/hooks/use-form-defaults.ts'

import { archiveSprint, moveSprintIssues, setSprintStatus } from './actions.ts'
import { FormErrors } from './form-ui.tsx'
import { formatUnixDate, getStoryPoints, issueHref } from './helpers.ts'
import { MoveSprintIssuesSchema } from './input-schemas.ts'
import { selectSprintFormStatus, SprintForm } from './sprint-form.tsx'
import type { MoveIssueField, SprintFormStatus, SubmissionState } from './sprint-form.tsx'
import type { Sprint, SprintIssue } from './types.ts'

const NO_STORY_POINTS = 0
const CARD = 'px-5 py-4 bg-surface border border-border rounded-lg mb-3 last:mb-0'
const selectMoveFormStatus = <Errors,>(
  state: SubmissionState<Errors> & { isSubmitting: boolean },
): SprintFormStatus<Errors> & { busy: boolean } => ({
  busy: state.isSubmitting,
  ...selectSprintFormStatus(state),
})

const selectMoveIssueCount = ({ values }: { values: { issueIds: string[] } }): number => values.issueIds.length

export const sumStoryPoints = (issues: Readonly<SprintIssue[]>): number =>
  issues.reduce((sum, issue) => sum + getStoryPoints(issue), NO_STORY_POINTS)

const StatusBadge = ({ status }: { status: Sprint['status'] }): JSX.Element => {
  const style = {
    planned: { background: 'var(--surface)', color: 'var(--text-muted)' },
    active: { background: 'var(--sprint-active-bg)', color: 'var(--status-in-progress)' },
    completed: { background: 'var(--sprint-completed-bg)', color: 'var(--status-done)' },
  }[status]
  return (
    <Badge className='border border-current font-semibold capitalize' style={style}>
      {status}
    </Badge>
  )
}

interface RowProps {
  sprint: Sprint
  sprints: Readonly<Sprint[]>
  issues: SprintIssue[]
  workspaceSlug: string
  projectId: string
  completeId: string | undefined
  completing: boolean
  completeError: string | undefined
  onStartComplete: () => void
  onConfirmComplete: () => void
  onCancelComplete: () => void
}

const renderMoveIssueRows = function renderMoveIssueRows(
  issues: SprintIssue[],
  field: MoveIssueField<string[]>,
  { workspaceSlug, busy }: { workspaceSlug: string; busy: boolean },
): JSX.Element[] {
  return issues.map((issue) => (
    <label key={issue.id} className='text-sm flex gap-2 items-center'>
      <input
        type='checkbox'
        checked={field.state.value.includes(issue.id)}
        onBlur={field.handleBlur}
        onChange={(event) => {
          field.handleChange(
            event.currentTarget.checked
              ? [...field.state.value, issue.id]
              : field.state.value.filter((id) => id !== issue.id),
          )
        }}
        disabled={busy}
      />
      <a className='text-accent' href={issueHref(issue, workspaceSlug)}>
        {issue.project_key}-{issue.number}: {issue.title}
      </a>
    </label>
  ))
}

const renderMoveDestination = function renderMoveDestination(
  field: MoveIssueField<string>,
  { sprint, sprints, busy }: { sprint: Sprint; sprints: Readonly<Sprint[]>; busy: boolean },
): JSX.Element {
  return (
    <select
      id={`move-target-${sprint.id}`}
      className='px-3 py-2 border border-border rounded bg-bg text-text-base'
      value={field.state.value}
      onBlur={field.handleBlur}
      onChange={(event) => {
        field.handleChange(event.currentTarget.value)
      }}
      disabled={busy}
    >
      <option value=''>Select sprint…</option>
      {sprints
        .filter((item) => item.id !== sprint.id && item.status !== 'completed')
        .map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
    </select>
  )
}

// Keep the label and separator as separate text children.
const MOVE_DESTINATION_LABEL = 'Destination'
const MoveIssuesForm = ({
  sprint,
  sprints,
  issues,
  workspaceSlug,
  projectId,
  onClose,
}: {
  sprint: Sprint
  sprints: Readonly<Sprint[]>
  issues: SprintIssue[]
  workspaceSlug: string
  projectId: string
  onClose: () => void
}): JSX.Element => {
  const defaults = useFormDefaults(() => ({
    workspaceSlug,
    projectId,
    sprintId: sprint.id,
    targetId: '',
    issueIds: issues.filter((issue) => issue.status_category !== 'done').map((issue) => issue.id),
  }))
  const standard = Schema.toStandardSchemaV1(MoveSprintIssuesSchema)
  const [error, setError] = useState<string>()
  const form = useForm({
    defaultValues: defaults,
    validators: { onMount: standard, onChange: standard, onSubmit: standard },
    onSubmit: async ({ value }) => {
      setError(undefined)
      try {
        unwrapResult(await moveSprintIssues(value))
        onClose()
      } catch (currentError) {
        setError(globalThis.String(currentError))
      }
    },
  })
  type MoveFormStatus = SprintFormStatus<typeof form.state.errors> & { busy: boolean }
  const renderMoveFields = ({ busy, canSubmit, errors, showErrors }: MoveFormStatus): JSX.Element => {
    const renderIssueSelection = (field: MoveIssueField<string[]>): JSX.Element => (
      <>{renderMoveIssueRows(issues, field, { workspaceSlug, busy })}</>
    )
    const renderIssueList = (): JSX.Element => (
      <div className='flex flex-col gap-1 mb-3'>
        <form.Field name='issueIds'>{renderIssueSelection}</form.Field>
        {Array.isArrayEmpty(issues) && <p className='text-text-muted text-sm'>No issues in this sprint.</p>}
      </div>
    )
    const renderDestinationField = (): JSX.Element => (
      <label className='text-sm' htmlFor={`move-target-${sprint.id}`}>
        {MOVE_DESTINATION_LABEL}{' '}
        <form.Field name='targetId'>{(field) => renderMoveDestination(field, { sprint, sprints, busy })}</form.Field>
      </label>
    )
    const renderMoveSubmit = (): JSX.Element => (
      <form.Subscribe selector={selectMoveIssueCount}>
        {(count) => (
          <Button type='submit' variant='primary' size='sm' disabled={busy || !canSubmit}>
            Move {count} issues
          </Button>
        )}
      </form.Subscribe>
    )
    return (
      <>
        <h3 className='text-sm font-semibold'>Move issues to another sprint</h3>
        {renderIssueList()}
        {renderDestinationField()}
        {showErrors && <FormErrors errors={errors} />}
        {isNonEmptyText(error) && (
          <p role='alert' className='text-danger-text text-xs'>
            {error}
          </p>
        )}
        {renderMoveSubmit()}
        <Button size='sm' variant='outline' disabled={busy} onClick={onClose}>
          Cancel
        </Button>
      </>
    )
  }
  return (
    <form
      className='mt-4'
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
    >
      <form.Subscribe<MoveFormStatus> selector={selectMoveFormStatus}>{renderMoveFields}</form.Subscribe>
    </form>
  )
}

const useSprintRowMutations = function useSprintRowMutations(
  sprint: Sprint,
  workspaceSlug: string,
  projectId: string,
): {
  busy: boolean
  error: string | undefined
  archive: boolean
  clearError: () => void
  openArchive: () => void
  cancelArchive: () => void
  changeStatus: (status: Sprint['status']) => Promise<void>
  archiveConfirmed: () => Promise<void>
} {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [archive, setArchive] = useState(false)
  const run = async (status: Sprint['status'] | 'archive'): Promise<void> => {
    if (busy) {
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const result =
        status === 'archive'
          ? await archiveSprint({ workspaceSlug, projectId, sprintId: sprint.id })
          : await setSprintStatus({ workspaceSlug, projectId, sprintId: sprint.id, status })
      unwrapResult(result)
      if (status === 'archive') {
        setArchive(false)
      }
    } catch (currentError) {
      setError(globalThis.String(currentError))
    }
    setBusy(false)
  }
  return {
    busy,
    error,
    archive,
    clearError: () => {
      setError(undefined)
    },
    openArchive: () => {
      setArchive(true)
    },
    cancelArchive: () => {
      setArchive(false)
    },
    changeStatus: async (status) => run(status),
    archiveConfirmed: async () => run('archive'),
  }
}

const renderSprintFacts = function renderSprintFacts(sprint: Sprint, sprintIssues: SprintIssue[]): JSX.Element {
  const done = sprintIssues.filter((issue) => issue.status_category === 'done')
  return (
    <div className='text-[0.8rem] text-text-muted flex gap-4 flex-wrap mb-2'>
      <span>
        Start: <strong className='text-text-base'>{formatUnixDate(sprint.startDate)}</strong>
      </span>
      <span>
        End: <strong className='text-text-base'>{formatUnixDate(sprint.endDate)}</strong>
      </span>
      <span>
        Issues:{' '}
        <strong className='text-text-base'>
          {done.length}/{sprintIssues.length}
        </strong>
      </span>
      <span>
        Story points:{' '}
        <strong className='text-text-base'>
          {sumStoryPoints(done)}/{sumStoryPoints(sprintIssues)}
        </strong>
      </span>
    </div>
  )
}

const renderSprintStatusActions = function renderSprintStatusActions({
  sprint,
  sprints,
  busy,
  completeId,
  completing,
  completeError,
  onStartComplete,
  onConfirmComplete,
  onCancelComplete,
  changeStatus,
}: Pick<
  RowProps,
  | 'sprint'
  | 'sprints'
  | 'completeId'
  | 'completing'
  | 'completeError'
  | 'onStartComplete'
  | 'onConfirmComplete'
  | 'onCancelComplete'
> & { busy: boolean; changeStatus: (status: Sprint['status']) => Promise<void> }): JSX.Element {
  const renderCompletionPrompt = (): JSX.Element => (
    <span className='inline-flex gap-[0.375rem] items-center flex-wrap'>
      <span className='text-[0.8rem] text-text-muted'>Mark complete?</span>
      <Button variant='danger' size='sm' disabled={completing} onClick={onConfirmComplete}>
        {completing ? '…' : 'Yes, complete'}
      </Button>
      <Button variant='outline' size='sm' disabled={completing} onClick={onCancelComplete}>
        Cancel
      </Button>
      {isNonEmptyText(completeError) && (
        <span role='alert' className='text-danger-text text-xs'>
          {completeError}
        </span>
      )}
    </span>
  )
  return (
    <>
      {sprint.status === 'planned' && (
        <Button
          variant='primary'
          size='sm'
          disabled={busy || sprints.some((other) => other.status === 'active')}
          onClick={() => {
            void changeStatus('active')
          }}
        >
          Start sprint
        </Button>
      )}
      {sprint.status === 'active' &&
        (completeId === sprint.id ? (
          renderCompletionPrompt()
        ) : (
          <Button variant='outline' size='sm' disabled={busy} onClick={onStartComplete}>
            Complete sprint
          </Button>
        ))}
      {sprint.status === 'completed' && (
        <Button
          variant='outline'
          size='sm'
          disabled={busy}
          onClick={() => {
            void changeStatus('planned')
          }}
        >
          Return to planned
        </Button>
      )}
    </>
  )
}

const renderSprintArchiveControl = function renderSprintArchiveControl({
  archive,
  busy,
  archiveConfirmed,
  cancelArchive,
  openArchive,
}: {
  archive: boolean
  busy: boolean
  archiveConfirmed: () => Promise<void>
  cancelArchive: () => void
  openArchive: () => void
}): JSX.Element {
  const renderArchivePrompt = (): JSX.Element => (
    <span className='inline-flex gap-2 items-center'>
      <span className='text-[0.8rem] text-text-muted'>Archive sprint? Issues will be unassigned.</span>
      <Button variant='danger' size='sm' disabled={busy} onClick={asyncEventHandler(archiveConfirmed)}>
        Yes, archive
      </Button>
      <Button
        variant='outline'
        size='sm'
        disabled={busy}
        onClick={() => {
          cancelArchive()
        }}
      >
        Cancel
      </Button>
    </span>
  )
  if (archive) {
    return renderArchivePrompt()
  }
  return (
    <Button
      variant='outline'
      size='sm'
      disabled={busy}
      onClick={() => {
        openArchive()
      }}
    >
      Archive
    </Button>
  )
}

export const SprintRow = ({
  sprint,
  sprints,
  issues,
  workspaceSlug,
  projectId,
  completeId,
  completing,
  completeError,
  onStartComplete,
  onConfirmComplete,
  onCancelComplete,
}: RowProps): JSX.Element => {
  const [editing, setEditing] = useState(false)
  const { busy, error, archive, clearError, openArchive, cancelArchive, changeStatus, archiveConfirmed } =
    useSprintRowMutations(sprint, workspaceSlug, projectId)
  const [moving, setMoving] = useState(false)
  const sprintIssues = issues.filter((issue) => issue.sprint_id === sprint.id)
  const query = new URLSearchParams({ projectId, workspace: workspaceSlug, sprintId: sprint.id })
  return (
    <div className={CARD}>
      <div className='flex items-center gap-3 flex-wrap mb-[0.375rem]'>
        <span className='font-semibold text-base text-text-base'>{sprint.name}</span>
        <StatusBadge status={sprint.status} />
      </div>
      {isNonEmptyText(sprint.goal) && <p className='text-sm text-text-muted italic mb-2'>{sprint.goal}</p>}
      {renderSprintFacts(sprint, sprintIssues)}
      {editing ? (
        <SprintForm
          id={`edit-${sprint.id}`}
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          sprint={sprint}
          onClose={() => {
            setEditing(false)
          }}
          submitLabel='Save sprint'
        />
      ) : (
        <div className='flex gap-2 items-center flex-wrap'>
          <Button as='a' href={`/issues?${query}`} variant='outline' size='sm'>
            View issues →
          </Button>
          <Button
            variant='outline'
            size='sm'
            disabled={busy}
            onClick={() => {
              setEditing(true)
              clearError()
            }}
          >
            Edit
          </Button>
          {renderSprintStatusActions({
            sprint,
            sprints,
            busy,
            completeId,
            completing,
            completeError,
            onStartComplete,
            onConfirmComplete,
            onCancelComplete,
            changeStatus,
          })}
          <Button
            variant='outline'
            size='sm'
            disabled={busy}
            onClick={() => {
              setMoving(!moving)
            }}
          >
            Move issues
          </Button>
          {renderSprintArchiveControl({ archive, busy, archiveConfirmed, cancelArchive, openArchive })}
        </div>
      )}
      {isNonEmptyText(error) && !editing && (
        <p role='alert' className='text-danger-text text-xs mt-2'>
          {error}
        </p>
      )}
      {moving && (
        <MoveIssuesForm
          sprint={sprint}
          sprints={sprints}
          issues={sprintIssues}
          projectId={projectId}
          workspaceSlug={workspaceSlug}
          onClose={() => {
            setMoving(false)
          }}
        />
      )}
    </div>
  )
}
