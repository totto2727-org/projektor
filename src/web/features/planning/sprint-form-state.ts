import { useForm } from '@tanstack/react-form'
import { Schema } from 'effect'

import { unixToDateInput } from './helpers.ts'
import { SprintFormSchema } from './input-schemas.ts'
import type { Sprint } from './types.ts'

const NO_SUBMISSION_ATTEMPTS = 0
export interface Draft {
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

export const selectSprintFormStatus = <Errors>(state: SubmissionState<Errors>): SprintFormStatus<Errors> => ({
  canSubmit: state.canSubmit,
  errors: state.errors,
  showErrors: state.isDirty || state.submissionAttempts > NO_SUBMISSION_ATTEMPTS,
})

export const selectSprintDates = ({ values }: { values: Pick<Draft, 'start' | 'end'> }): Readonly<[string, string]> => [
  values.start,
  values.end,
]

export const emptyDraft = (): Draft => ({ name: '', goal: '', start: '', end: '' })
export const fromSprint = (sprint: Sprint): Draft => ({
  name: sprint.name,
  goal: sprint.goal ?? '',
  start: unixToDateInput(sprint.startDate),
  end: unixToDateInput(sprint.endDate),
})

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

export const useSprintFieldForm = function useSprintFieldForm(defaults: SprintFormValues): SprintFormApi {
  const standard = Schema.toStandardSchemaV1(SprintFormSchema)
  return useForm({
    defaultValues: defaults,
    validators: { onMount: standard, onChange: standard, onSubmit: standard },
  })
}

export interface MoveIssueField<Value> {
  handleBlur: () => void
  handleChange: (value: Value) => void
  state: { value: Value }
}
