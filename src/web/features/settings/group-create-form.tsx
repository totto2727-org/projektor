'use client'

import { useForm } from '@tanstack/react-form'
import { Schema } from 'effect'
import { useCallback, useEffect } from 'react'
import type { ChangeEvent, JSX } from 'react'

import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { FormErrors } from '@/features/planning/form-ui.tsx'
import { useFormDefaults } from '@/hooks/use-form-defaults.ts'

import { CreateGroupInputSchema } from './input-schemas.ts'

interface GroupFormStatus<Errors> {
  canSubmit: boolean
  dirty: boolean
  errors: Errors
}

const selectGroupFormStatus = <Errors,>(state: {
  canSubmit: boolean
  isDirty: boolean
  errors: Errors
}): GroupFormStatus<Errors> => ({ canSubmit: state.canSubmit, dirty: state.isDirty, errors: state.errors })

export const useCreateGroupForm = ({
  workspaceSlug,
  createResult,
  createAction,
  busy,
}: {
  workspaceSlug: string
  createResult: { ok: boolean } | undefined
  createAction: (data: FormData) => void
  busy: boolean
}): JSX.Element => {
  const defaults = useFormDefaults(() => ({ workspaceSlug, name: '' }))
  const standard = Schema.toStandardSchemaV1(CreateGroupInputSchema)
  const form = useForm({
    defaultValues: defaults,
    validators: { onMount: standard, onChange: standard, onSubmit: standard },
  })
  useEffect(() => {
    if (createResult?.ok === true) {
      form.reset()
    }
  }, [createResult, form])
  const changeName = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      form.setFieldValue('name', event.currentTarget.value)
    },
    [form],
  )
  const renderNewGroupNameField = (): JSX.Element => (
    <form.Field name='name'>
      {(field) => (
        <Input
          aria-label='New group name'
          name='name'
          placeholder='New group name'
          value={field.state.value}
          maxLength={100}
          disabled={busy}
          onBlur={field.handleBlur}
          onChange={changeName}
        />
      )}
    </form.Field>
  )
  const renderCreateGroupSubmission = ({
    canSubmit,
    dirty,
    errors,
  }: GroupFormStatus<typeof form.state.errors>): JSX.Element => (
    <>
      <Button type='submit' variant='primary' disabled={busy || !canSubmit}>
        Create group
      </Button>
      {dirty && <FormErrors errors={errors} />}
    </>
  )
  return (
    <form className='flex items-center gap-2 mb-4' action={createAction}>
      <input type='hidden' name='workspaceSlug' value={workspaceSlug} />
      {renderNewGroupNameField()}
      <form.Subscribe<GroupFormStatus<typeof form.state.errors>> selector={selectGroupFormStatus}>
        {renderCreateGroupSubmission}
      </form.Subscribe>
    </form>
  )
}
