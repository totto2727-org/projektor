'use client'

import { useForm } from '@tanstack/react-form'
import { Array, Schema } from 'effect'
import { useCallback, useState } from 'react'
import type { ChangeEvent, JSX, SubmitEvent } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { unwrapResult } from '@/client/functions.ts'
import { Button } from '@/components/ui/button.tsx'
import { useFormDefaults } from '@/hooks/use-form-defaults.ts'

import { moveSprintIssues } from './actions.ts'
import { FormErrors } from './form-ui.tsx'
import { issueHref } from './helpers.ts'
import { MoveSprintIssuesSchema } from './input-schemas.ts'
import { selectSprintFormStatus } from './sprint-form-state.ts'
import type { MoveIssueField, SprintFormStatus, SubmissionState } from './sprint-form-state.ts'
import type { Sprint, SprintIssue } from './types.ts'

const selectMoveFormStatus = <Errors,>(
  state: SubmissionState<Errors> & { isSubmitting: boolean },
): SprintFormStatus<Errors> & { busy: boolean } => ({
  busy: state.isSubmitting,
  ...selectSprintFormStatus(state),
})

const selectMoveIssueCount = ({ values }: { values: { issueIds: string[] } }): number => values.issueIds.length

const MoveIssueRows = ({
  issues,
  field,
  workspaceSlug,
  busy,
}: {
  issues: SprintIssue[]
  field: MoveIssueField<string[]>
  workspaceSlug: string
  busy: boolean
}): JSX.Element[] => {
  const changeSelection = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const { checked, value } = event.currentTarget
      field.handleChange(checked ? [...field.state.value, value] : field.state.value.filter((id) => id !== value))
    },
    [field],
  )
  return issues.map((issue) => (
    <label key={issue.id} className='text-sm flex gap-2 items-center'>
      <input
        type='checkbox'
        checked={field.state.value.includes(issue.id)}
        onBlur={field.handleBlur}
        value={issue.id}
        onChange={changeSelection}
        disabled={busy}
      />
      <a className='text-accent' href={issueHref(issue, workspaceSlug)}>
        {issue.project_key}-{issue.number}: {issue.title}
      </a>
    </label>
  ))
}

const MoveDestination = ({
  field,
  sprint,
  sprints,
  busy,
}: {
  field: MoveIssueField<string>
  sprint: Sprint
  sprints: Readonly<Sprint[]>
  busy: boolean
}): JSX.Element => {
  const { handleChange } = field
  const changeDestination = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      handleChange(event.currentTarget.value)
    },
    [handleChange],
  )
  return (
    <select
      id={`move-target-${sprint.id}`}
      className='px-3 py-2 border border-border rounded bg-bg text-text-base'
      value={field.state.value}
      onBlur={field.handleBlur}
      onChange={changeDestination}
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
export const MoveIssuesForm = ({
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
  const submitMove = useCallback(
    (event: SubmitEvent<HTMLFormElement>) => {
      event.preventDefault()
      void form.handleSubmit()
    },
    [form],
  )
  type MoveFormStatus = SprintFormStatus<typeof form.state.errors> & { busy: boolean }
  const renderMoveFields = ({ busy, canSubmit, errors, showErrors }: MoveFormStatus): JSX.Element => {
    const renderIssueSelection = (field: MoveIssueField<string[]>): JSX.Element => (
      <MoveIssueRows issues={issues} field={field} workspaceSlug={workspaceSlug} busy={busy} />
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
        <form.Field name='targetId'>
          {(field) => <MoveDestination field={field} sprint={sprint} sprints={sprints} busy={busy} />}
        </form.Field>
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
    <form className='mt-4' noValidate onSubmit={submitMove}>
      <form.Subscribe<MoveFormStatus> selector={selectMoveFormStatus}>{renderMoveFields}</form.Subscribe>
    </form>
  )
}
