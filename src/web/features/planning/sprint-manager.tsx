'use client'

import { useForm } from '@tanstack/react-form'
import { String, Array, Predicate, Schema } from 'effect'
import { useActionState, useEffect, useEffectEvent, useState } from 'react'
import type { JSX } from 'react'

import { hasSingleItem } from '#contracts/item-count.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { Badge } from '@/components/ui/badge.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import type { ActionResult } from '@/function-result.ts'
import { useFormDefaults } from '@/hooks/use-form-defaults.ts'

import { archiveSprint, createSprint, editSprint, moveSprintIssues, setSprintStatus } from './actions.ts'
import { FormErrors } from './form-ui.tsx'
import { formatUnixDate, getStoryPoints, issueHref, unixToDateInput } from './helpers.ts'
import { calendarOffset, MoveSprintIssuesSchema, SprintFormSchema } from './input-schemas.ts'
import type { SprintListMode } from './input-schemas.ts'
import type { ProjectIdentity, Sprint, SprintIssue } from './types.ts'

const TAB_LABEL_REMAINDER_START = 1
const VELOCITY_HISTORY_START = -6
const NO_SUBMISSION_ATTEMPTS = 0
const NO_STORY_POINTS = 0
const MIN_POINT_AXIS_MAX = 1
const BAR_AREA_HEIGHT_PX = 100
const ZERO_BAR_HEIGHT_PX = 0
const MIN_VISIBLE_BAR_HEIGHT_PX = 2
const EMPTY_SPRINT_ISSUES: SprintIssue[] = []

const CARD = 'px-5 py-4 bg-surface border border-border rounded-lg mb-3 last:mb-0'
const LABEL = 'block text-[0.78rem] font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]'
interface Draft {
  name: string
  goal: string
  start: string
  end: string
}
interface SubmissionState<Errors> {
  canSubmit: boolean
  errors: Errors
  isDirty: boolean
  submissionAttempts: number
}

interface SprintFormStatus<Errors> {
  canSubmit: boolean
  errors: Errors
  showErrors: boolean
}

const selectSprintFormStatus = <Errors,>(state: SubmissionState<Errors>): SprintFormStatus<Errors> => ({
  canSubmit: state.canSubmit,
  errors: state.errors,
  showErrors: state.isDirty || state.submissionAttempts > NO_SUBMISSION_ATTEMPTS,
})

const selectMoveFormStatus = <Errors,>(
  state: SubmissionState<Errors> & { isSubmitting: boolean },
): SprintFormStatus<Errors> & { busy: boolean } => ({
  busy: state.isSubmitting,
  ...selectSprintFormStatus(state),
})

const selectSprintDates = ({ values }: { values: Pick<Draft, 'start' | 'end'> }): Readonly<[string, string]> => [
  values.start,
  values.end,
]

const selectMoveIssueCount = ({ values }: { values: { issueIds: string[] } }): number => values.issueIds.length

const emptyDraft = (): Draft => ({ name: '', goal: '', start: '', end: '' })
const fromSprint = (sprint: Sprint): Draft => ({
  name: sprint.name,
  goal: sprint.goal ?? '',
  start: unixToDateInput(sprint.startDate),
  end: unixToDateInput(sprint.endDate),
})

const sumStoryPoints = (issues: Readonly<SprintIssue[]>): number =>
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

const renderSprintInput = function renderSprintInput(
  field: MoveIssueField<string>,
  options: {
    id: string
    name: keyof Draft
    type: 'text' | 'date'
    placeholder?: string
    required?: boolean
    maxLength?: number
    busy: boolean
  },
): JSX.Element {
  return (
    <Input
      id={options.id}
      name={options.name}
      type={options.type}
      placeholder={options.placeholder}
      value={field.state.value}
      onBlur={field.handleBlur}
      onChange={(event) => {
        field.handleChange(event.currentTarget.value)
      }}
      required={options.required}
      maxLength={options.maxLength}
      disabled={options.busy}
    />
  )
}

type SprintFormValues = Draft & { workspaceSlug: string; projectId: string }
type SprintFormValidator = ReturnType<typeof Schema.toStandardSchemaV1<typeof SprintFormSchema>>
type SprintFormApi = ReturnType<
  typeof useForm<
    SprintFormValues,
    SprintFormValidator,
    SprintFormValidator,
    undefined,
    undefined,
    undefined,
    SprintFormValidator,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined
  >
>

const useSprintFieldForm = function useSprintFieldForm(defaults: SprintFormValues): SprintFormApi {
  const standard = Schema.toStandardSchemaV1(SprintFormSchema)
  return useForm({
    defaultValues: defaults,
    validators: { onMount: standard, onChange: standard, onSubmit: standard },
  })
}

const renderSprintFormInputs = function renderSprintFormInputs(
  form: ReturnType<typeof useSprintFieldForm>,
  id: string,
  busy: boolean,
): JSX.Element {
  const renderSprintNameField = (): JSX.Element => (
    <div className='mb-4'>
      <label className={LABEL} htmlFor={`${id}-name`}>
        Name *
      </label>
      <form.Field name='name'>
        {(field) =>
          renderSprintInput(field, {
            id: `${id}-name`,
            name: 'name',
            type: 'text',
            placeholder: 'e.g. Sprint 1',
            required: true,
            maxLength: 100,
            busy,
          })
        }
      </form.Field>
    </div>
  )
  const renderSprintGoalField = (): JSX.Element => (
    <div className='mb-4'>
      <label className={LABEL} htmlFor={`${id}-goal`}>
        Goal (optional)
      </label>
      <form.Field name='goal'>
        {(field) =>
          renderSprintInput(field, {
            id: `${id}-goal`,
            name: 'goal',
            type: 'text',
            placeholder: 'What do you want to achieve this sprint?',
            maxLength: 280,
            busy,
          })
        }
      </form.Field>
    </div>
  )
  const renderSprintStartField = (): JSX.Element => (
    <div className='flex-1'>
      <label className={LABEL} htmlFor={`${id}-start`}>
        Start date (optional)
      </label>
      <form.Field name='start'>
        {(field) => renderSprintInput(field, { id: `${id}-start`, name: 'start', type: 'date', busy })}
      </form.Field>
    </div>
  )
  const renderSprintEndField = (): JSX.Element => (
    <div className='flex-1'>
      <label className={LABEL} htmlFor={`${id}-end`}>
        End date (optional)
      </label>
      <form.Field name='end'>
        {(field) => renderSprintInput(field, { id: `${id}-end`, name: 'end', type: 'date', busy })}
      </form.Field>
    </div>
  )
  return (
    <>
      {renderSprintNameField()}
      {renderSprintGoalField()}
      <div className='flex flex-col sm:flex-row gap-4 mb-4'>
        {renderSprintStartField()}
        {renderSprintEndField()}
      </div>
    </>
  )
}

const SprintForm = ({
  id,
  workspaceSlug,
  projectId,
  sprint,
  onClose,
  submitLabel,
}: {
  id: string
  workspaceSlug: string
  projectId: string
  sprint?: Sprint
  onClose: () => void
  submitLabel: string
}): JSX.Element => {
  const defaults = useFormDefaults(() => ({
    workspaceSlug,
    projectId,
    ...(sprint ? fromSprint(sprint) : emptyDraft()),
  }))
  const [result, formAction, busy] = useActionState<ActionResult<{ id: string } | { ok: true }> | null, FormData>(
    sprint && String.isNonEmpty(sprint.id) ? editSprint : createSprint,
    null,
  )
  const closeAfterSuccess = useEffectEvent(onClose)
  useEffect(() => {
    if (result?.ok === true) {
      closeAfterSuccess()
    }
  }, [result])
  const form = useSprintFieldForm(defaults)
  const renderOffsetFields = (): JSX.Element => {
    const { Subscribe } = form
    return (
      <Subscribe selector={selectSprintDates}>
        {([start, end]) => (
          <>
            <input type='hidden' name='startOffset' value={calendarOffset(start)} />
            <input type='hidden' name='endOffset' value={calendarOffset(end)} />
          </>
        )}
      </Subscribe>
    )
  }
  type FormStatus = SprintFormStatus<typeof form.state.errors>
  const renderSprintFields = ({ canSubmit, errors, showErrors }: FormStatus): JSX.Element => (
    <>
      {renderSprintFormInputs(form, id, busy)}
      {result?.ok === false && (
        <p role='alert' className='text-danger-text text-[0.8rem] m-0 mb-3'>
          {result.message}
        </p>
      )}
      {showErrors && <FormErrors errors={errors} />}
      <div className='flex gap-2 max-sm:flex-col'>
        <Button type='submit' variant='primary' size='sm' className='max-sm:w-full' disabled={busy || !canSubmit}>
          {busy ? 'Saving…' : submitLabel}
        </Button>
        <Button variant='outline' size='sm' className='max-sm:w-full' onClick={onClose} disabled={busy}>
          Cancel
        </Button>
      </div>
    </>
  )
  return (
    <form action={formAction}>
      <input type='hidden' name='workspaceSlug' value={defaults.workspaceSlug} />
      <input type='hidden' name='projectId' value={defaults.projectId} />
      {isNonEmptyText(sprint?.id) && <input type='hidden' name='sprintId' value={sprint.id} />}
      {renderOffsetFields()}
      <form.Subscribe<FormStatus> selector={selectSprintFormStatus}>{renderSprintFields}</form.Subscribe>
    </form>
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

const SprintRow = ({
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

const CompletionSummaryPanel = ({
  summary,
  workspaceSlug,
  onClose,
}: {
  summary: { sprint: Sprint; issues: SprintIssue[] }
  workspaceSlug: string
  onClose: () => void
}): JSX.Element => {
  const { sprint, issues } = summary
  const done = issues.filter((issue) => issue.status_category === 'done')
  const totalSP = sumStoryPoints(issues)
  const doneSP = sumStoryPoints(done)
  const renderCompletionTotals = (): JSX.Element => (
    <div className='flex gap-6 mb-4 text-sm flex-wrap'>
      <div>
        <span className='text-text-muted'>Issues:</span>{' '}
        <strong className='text-text-base'>
          {done.length}/{issues.length}
        </strong>
      </div>
      {totalSP > NO_STORY_POINTS && (
        <div>
          <span className='text-text-muted'>Story points:</span>{' '}
          <strong className='text-text-base'>
            {doneSP}/{totalSP}
          </strong>
        </div>
      )}
    </div>
  )
  const renderCompletedIssueLinks = (): JSX.Element[] =>
    done.map((issue) => (
      <li key={issue.id}>
        <a href={issueHref(issue, workspaceSlug)} className='text-sm text-accent no-underline hover:underline'>
          {issue.title}
        </a>
      </li>
    ))
  return (
    <div className='mb-6 px-5 py-4 bg-success-bg border border-success-border rounded-lg'>
      <div className='flex justify-between items-start mb-3'>
        <h3 className='m-0 text-base font-semibold text-text-base'>Sprint complete: {sprint.name}</h3>
        <button type='button' className='text-sm text-text-muted hover:text-text-base' onClick={onClose}>
          Close
        </button>
      </div>
      {(Predicate.isNotNullish(sprint.startDate) || Predicate.isNotNullish(sprint.endDate)) && (
        <p className='text-sm text-text-muted m-0 mb-3'>
          {formatUnixDate(sprint.startDate)} – {formatUnixDate(sprint.endDate)}
        </p>
      )}
      {renderCompletionTotals()}
      {Array.isArrayNonEmpty(done) && (
        <div>
          <p className='m-0 mb-2 text-[0.78rem] font-semibold text-text-muted uppercase tracking-[0.04em]'>
            Completed issues
          </p>
          <ul className='m-0 p-0 list-none flex flex-col gap-1'>{renderCompletedIssueLinks()}</ul>
        </div>
      )}
    </div>
  )
}

const renderVelocityLegend = function renderVelocityLegend(): JSX.Element {
  return (
    <div className='mt-3 flex gap-4 text-xs text-text-muted'>
      <span className='inline-flex items-center gap-1'>
        <span className='inline-block w-3 h-2 rounded-xs bg-status-done opacity-80' />
        Completed SP
      </span>
      <span className='inline-flex items-center gap-1'>
        <span className='inline-block w-3 h-2 rounded-xs bg-velocity-bar-bg' />
        Total SP
      </span>
    </div>
  )
}

const VelocityChart = ({ sprints, issues }: { sprints: Readonly<Sprint[]>; issues: SprintIssue[] }): JSX.Element => {
  const data = sprints.map((sprint) => {
    const rows = issues.filter((issue) => issue.sprint_id === sprint.id)
    return {
      sprint,
      pointsCompleted: sumStoryPoints(rows.filter((issue) => issue.status_category === 'done')),
      pointsTotal: sumStoryPoints(rows),
    }
  })
  const max = Math.max(MIN_POINT_AXIS_MAX, ...data.map((row) => row.pointsTotal))
  const renderVelocityBars = (): JSX.Element[] =>
    data.map(({ sprint, pointsCompleted, pointsTotal }) => {
      const totalH = Math.round((pointsTotal / max) * BAR_AREA_HEIGHT_PX)
      const doneH =
        totalH > ZERO_BAR_HEIGHT_PX ? Math.round((pointsCompleted / pointsTotal) * totalH) : ZERO_BAR_HEIGHT_PX
      return (
        <div key={sprint.id} className='flex-1 flex flex-col items-center justify-end min-w-0 h-[148px]'>
          <div className='text-[0.7rem] font-semibold text-text-base mb-1'>
            {pointsCompleted}
            {pointsTotal > NO_STORY_POINTS && pointsCompleted !== pointsTotal && (
              <span className='font-normal text-text-muted'>/{pointsTotal}</span>
            )}
          </div>
          <div
            className='relative w-full rounded-t bg-velocity-bar-bg'
            style={{ height: `${Math.max(totalH, MIN_VISIBLE_BAR_HEIGHT_PX)}px` }}
          >
            {doneH > ZERO_BAR_HEIGHT_PX && (
              <div
                className='absolute bottom-0 left-0 right-0 rounded-t bg-status-done opacity-80'
                style={{ height: `${doneH}px` }}
              />
            )}
          </div>
          <div className='mt-1 text-[0.65rem] text-text-muted truncate w-full text-center leading-tight px-1'>
            {sprint.name}
          </div>
        </div>
      )
    })
  return (
    <div className='mt-8 p-5 bg-surface border border-border rounded-lg'>
      <h2 className='m-0 mb-4 text-base font-semibold text-text-base'>Velocity</h2>
      <div>
        <div className='flex items-end gap-2 h-[148px]'>{renderVelocityBars()}</div>
        {renderVelocityLegend()}
      </div>
    </div>
  )
}
const renderSprintHeading = function renderSprintHeading(
  project: ProjectIdentity | undefined,
  scopeQuery: URLSearchParams,
): JSX.Element {
  return (
    <>
      {project && (
        <nav className='text-sm text-text-muted mb-2'>
          <a href='/' className='text-text-muted no-underline'>
            Projects
          </a>
          <span className='mx-[0.375rem]'>/</span>
          <a href={`/projects/view?${scopeQuery}`} className='text-text-muted no-underline'>
            {project.name}
          </a>
          <span className='mx-[0.375rem]'>/</span>Sprints
        </nav>
      )}
      <div className='flex items-center gap-3 mb-5'>
        <h1 className='m-0 text-2xl font-bold text-text-base'>Sprints</h1>
        {project && (
          <span className='font-mono text-xs px-2 py-[0.125rem] rounded bg-surface border border-border text-text-muted'>
            {project.key}
          </span>
        )}
      </div>
    </>
  )
}

const renderSprintStatusViews = function renderSprintStatusViews(
  projectId: string,
  workspaceSlug: string,
  mode: SprintListMode,
): JSX.Element {
  return (
    <nav className='flex flex-wrap gap-2 mb-4 border-0 p-0' aria-label='Sprint status views'>
      {(['all', 'planned', 'active', 'completed'] as const).map((value) => (
        <Button
          key={value}
          as='a'
          href={`/sprints?${new URLSearchParams({ projectId, workspace: workspaceSlug, status: value })}`}
          size='sm'
          variant={mode === value ? 'primary' : 'outline'}
          aria-current={mode === value ? 'page' : undefined}
        >
          {value === 'completed' ? 'History' : value[0].toUpperCase() + value.slice(TAB_LABEL_REMAINDER_START)}
        </Button>
      ))}
    </nav>
  )
}

const renderSprintCreation = function renderSprintCreation({
  active,
  workspaceSlug,
  projectId,
  onClose,
}: {
  active: Sprint[]
  workspaceSlug: string
  projectId: string
  onClose: () => void
}): JSX.Element {
  return (
    <div className='mb-6 px-5 py-4 bg-surface border border-border rounded-lg'>
      <h3 className='m-0 mb-4 text-base font-semibold text-text-base'>New sprint</h3>
      {Array.isArrayNonEmpty(active) && (
        <div
          role='alert'
          className='mb-[0.875rem] px-3 py-2 bg-danger-bg border border-danger-border rounded text-[0.8rem] text-danger-text'
        >
          A sprint is already active. Only one sprint can be active at a time. The backend will reject activating a
          second one.
        </div>
      )}
      <SprintForm
        id='spr'
        workspaceSlug={workspaceSlug}
        projectId={projectId}
        onClose={onClose}
        submitLabel='Create sprint'
      />
    </div>
  )
}

const renderSprintListControls = function renderSprintListControls(
  allSprints: Readonly<Sprint[]>,
  showCreate: boolean,
  onCreate: () => void,
): JSX.Element {
  return (
    <div className='flex justify-between items-center mb-4'>
      <p className='m-0 text-sm text-text-muted'>
        {allSprints.length} sprint{hasSingleItem(allSprints) ? '' : 's'}
      </p>
      {!showCreate && (
        <Button
          variant='primary'
          size='sm'
          onClick={() => {
            onCreate()
          }}
        >
          + New sprint
        </Button>
      )}
    </div>
  )
}

interface SprintManagerProps {
  projectId: string
  workspaceSlug: string
  initialSprints: Readonly<Sprint[]>
  initialIssues?: SprintIssue[]
  /** Full canonical context for activation, moves and velocity, not list selection. */
  allSprints?: Readonly<Sprint[]>
  mode?: SprintListMode
  project?: ProjectIdentity
}

const renderActiveSprintNotice = function renderActiveSprintNotice(
  active: Sprint[],
  showCreate: boolean,
): JSX.Element | undefined {
  if (Array.isArrayEmpty(active) || showCreate) {
    return undefined
  }
  return (
    <output className='block mb-4 px-[0.875rem] py-[0.625rem] bg-sprint-notice-bg border border-sprint-notice-border rounded-md text-sm text-status-in-progress'>
      Sprint <strong>{active[0].name}</strong> is currently active.
    </output>
  )
}

const renderEmptySprintList = function renderEmptySprintList(mode: SprintListMode): JSX.Element {
  return (
    <div className='p-8 text-center text-text-muted bg-surface rounded-lg border border-border'>
      <p className='m-0 mb-2'>{mode === 'all' ? 'No sprints yet.' : `No ${mode} sprints.`}</p>
      <p className='m-0 text-sm'>Create a sprint to organise issues into time-boxed iterations.</p>
    </div>
  )
}

/**
 * Data stays prop-owned. A same-URL server refresh changes the list, not an open draft.
 *
 * @param {{ projectId: string; workspaceSlug: string; initialSprints: Readonly<Sprint[]>; initialIssues?: SprintIssue[]; allSprints?: Readonly<Sprint[]>; mode?: SprintListMode; project?: ProjectIdentity }} props The project scope and server-supplied sprint list, canonical sprints, and issues.
 * @returns {JSX.Element} The sprint list and its creation, editing, and issue controls.
 */
export const SprintManager = ({
  projectId,
  workspaceSlug,
  initialSprints: sprints,
  initialIssues: issues = EMPTY_SPRINT_ISSUES,
  allSprints = sprints,
  mode = 'all',
  project,
}: SprintManagerProps): JSX.Element => {
  const [showCreate, setShowCreate] = useState(false)
  const [completeId, setCompleteId] = useState<string>()
  const [completing, setCompleting] = useState(false)
  const [completeError, setCompleteError] = useState<string>()
  const [summary, setSummary] = useState<{ sprint: Sprint; issues: SprintIssue[] }>()
  const active = allSprints.filter((sprint) => sprint.status === 'active')
  const completed = allSprints.filter((sprint) => sprint.status === 'completed')
  const complete = async function complete(sprint: Sprint): Promise<void> {
    if (completing) {
      return
    }
    setCompleting(true)
    setCompleteError(undefined)
    // Snapshot the SSR issues before the mutation refresh, as in the original summary.
    const completedIssues = issues.filter((issue) => issue.sprint_id === sprint.id)
    try {
      unwrapResult(
        await setSprintStatus({
          workspaceSlug,
          projectId,
          sprintId: sprint.id,
          status: 'completed',
        }),
      )
      setCompleteId(undefined)
      setSummary({ sprint, issues: completedIssues })
    } catch (error) {
      setCompleteError(globalThis.String(error))
    }
    setCompleting(false)
  }
  const scopeQuery = new URLSearchParams({ projectId, workspace: workspaceSlug })
  return (
    <div>
      {renderSprintHeading(project, scopeQuery)}
      {summary && (
        <CompletionSummaryPanel
          summary={summary}
          workspaceSlug={workspaceSlug}
          onClose={() => {
            setSummary(undefined)
          }}
        />
      )}
      {renderActiveSprintNotice(active, showCreate)}
      {renderSprintListControls(allSprints, showCreate, () => {
        setShowCreate(true)
      })}
      {showCreate &&
        renderSprintCreation({
          active,
          workspaceSlug,
          projectId,
          onClose: () => {
            setShowCreate(false)
          },
        })}
      {renderSprintStatusViews(projectId, workspaceSlug, mode)}
      {Array.isReadonlyArrayEmpty(sprints)
        ? renderEmptySprintList(mode)
        : sprints.map((sprint) => (
            <SprintRow
              key={sprint.id}
              sprint={sprint}
              sprints={allSprints}
              issues={issues}
              workspaceSlug={workspaceSlug}
              projectId={projectId}
              completeId={completeId}
              completing={completing}
              completeError={completeError}
              onStartComplete={() => {
                setCompleteId(sprint.id)
                setCompleteError(undefined)
              }}
              onConfirmComplete={() => {
                void complete(sprint)
              }}
              onCancelComplete={() => {
                setCompleteId(undefined)
              }}
            />
          ))}
      {Array.isArrayNonEmpty(completed) && (
        <VelocityChart sprints={completed.slice(VELOCITY_HISTORY_START)} issues={issues} />
      )}
    </div>
  )
}

interface MoveIssueField<Value> {
  handleBlur: () => void
  handleChange: (value: Value) => void
  state: { value: Value }
}
