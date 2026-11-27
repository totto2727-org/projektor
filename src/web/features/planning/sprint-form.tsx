'use client'

import { useForm } from '@tanstack/react-form'
import { String, Schema } from 'effect'
import { useActionState, useEffect, useEffectEvent } from 'react'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import type { ActionResult } from '@/function-result.ts'
import { useFormDefaults } from '@/hooks/use-form-defaults.ts'

import { createSprint, editSprint } from './actions.ts'
import { FormErrors } from './form-ui.tsx'
import { unixToDateInput } from './helpers.ts'
import { calendarOffset, SprintFormSchema } from './input-schemas.ts'
import type { Sprint } from './types.ts'

const NO_SUBMISSION_ATTEMPTS = 0
const LABEL = 'block text-[0.78rem] font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]'
interface Draft {
  name: string
  goal: string
  start: string
  end: string
}
export interface SubmissionState<Errors> {
  canSubmit: boolean
  errors: Errors
  isDirty: boolean
  submissionAttempts: number
}

export interface SprintFormStatus<Errors> {
  canSubmit: boolean
  errors: Errors
  showErrors: boolean
}

export const selectSprintFormStatus = <Errors,>(state: SubmissionState<Errors>): SprintFormStatus<Errors> => ({
  canSubmit: state.canSubmit,
  errors: state.errors,
  showErrors: state.isDirty || state.submissionAttempts > NO_SUBMISSION_ATTEMPTS,
})

const selectSprintDates = ({ values }: { values: Pick<Draft, 'start' | 'end'> }): Readonly<[string, string]> => [
  values.start,
  values.end,
]

const emptyDraft = (): Draft => ({ name: '', goal: '', start: '', end: '' })
const fromSprint = (sprint: Sprint): Draft => ({
  name: sprint.name,
  goal: sprint.goal ?? '',
  start: unixToDateInput(sprint.startDate),
  end: unixToDateInput(sprint.endDate),
})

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

export const SprintForm = ({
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

export interface MoveIssueField<Value> {
  handleBlur: () => void
  handleChange: (value: Value) => void
  state: { value: Value }
}
