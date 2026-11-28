'use client'

import { String } from 'effect'
import { useCallback, useActionState, useEffect, useEffectEvent } from 'react'
import type { ChangeEvent, JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import type { ActionResult } from '@/function-result.ts'
import { useFormDefaults } from '@/hooks/use-form-defaults.ts'

import { createSprint, editSprint } from './actions.ts'
import { FormErrors } from './form-ui.tsx'
import { calendarOffset } from './input-schemas.ts'
import {
  emptyDraft,
  fromSprint,
  selectSprintDates,
  selectSprintFormStatus,
  useSprintFieldForm,
} from './sprint-form-state.ts'
import type { Draft, MoveIssueField, SprintFormStatus } from './sprint-form-state.ts'
import type { Sprint } from './types.ts'

const LABEL = 'block text-[0.78rem] font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]'
const SprintInput = (options: {
  field: MoveIssueField<string>
  id: string
  name: keyof Draft
  type: 'text' | 'date'
  placeholder?: string
  required?: boolean
  maxLength?: number
  busy: boolean
}): JSX.Element => {
  const { field } = options
  const { handleChange } = field
  const changeValue = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      handleChange(event.currentTarget.value)
    },
    [handleChange],
  )
  return (
    <Input
      id={options.id}
      name={options.name}
      type={options.type}
      placeholder={options.placeholder}
      value={field.state.value}
      onBlur={field.handleBlur}
      onChange={changeValue}
      required={options.required}
      maxLength={options.maxLength}
      disabled={options.busy}
    />
  )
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
        {(field) => (
          <SprintInput
            field={field}
            id={`${id}-name`}
            name='name'
            type='text'
            placeholder='e.g. Sprint 1'
            required
            maxLength={100}
            busy={busy}
          />
        )}
      </form.Field>
    </div>
  )
  const renderSprintGoalField = (): JSX.Element => (
    <div className='mb-4'>
      <label className={LABEL} htmlFor={`${id}-goal`}>
        Goal (optional)
      </label>
      <form.Field name='goal'>
        {(field) => (
          <SprintInput
            field={field}
            id={`${id}-goal`}
            name='goal'
            type='text'
            placeholder='What do you want to achieve this sprint?'
            maxLength={280}
            busy={busy}
          />
        )}
      </form.Field>
    </div>
  )
  const renderSprintStartField = (): JSX.Element => (
    <div className='flex-1'>
      <label className={LABEL} htmlFor={`${id}-start`}>
        Start date (optional)
      </label>
      <form.Field name='start'>
        {(field) => <SprintInput field={field} id={`${id}-start`} name='start' type='date' busy={busy} />}
      </form.Field>
    </div>
  )
  const renderSprintEndField = (): JSX.Element => (
    <div className='flex-1'>
      <label className={LABEL} htmlFor={`${id}-end`}>
        End date (optional)
      </label>
      <form.Field name='end'>
        {(field) => <SprintInput field={field} id={`${id}-end`} name='end' type='date' busy={busy} />}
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
  const [result, formAction, busy] = useActionState<ActionResult<{ id: string } | { ok: true }> | undefined, FormData>(
    sprint && String.isNonEmpty(sprint.id) ? editSprint : createSprint,
    undefined,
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
        {/* oxlint-disable-next-line react/forbid-component-props -- Button forwards responsive width to its visible submit control. */}
        <Button type='submit' variant='primary' size='sm' className='max-sm:w-full' disabled={busy || !canSubmit}>
          {busy ? 'Saving…' : submitLabel}
        </Button>
        {/* oxlint-disable-next-line react/forbid-component-props -- Button forwards responsive width to its visible cancel control. */}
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
