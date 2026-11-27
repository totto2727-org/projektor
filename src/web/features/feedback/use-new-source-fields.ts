'use client'
import { useForm, useSelector } from '@tanstack/react-form'
import { Schema } from 'effect'

import { SourceFields } from '#contracts/web-schemas/feedback.ts'

const validator = Schema.toStandardSchemaV1(SourceFields)
type SourceFormFields = typeof SourceFields.Type & {
  valid: boolean
  validationErrors: Readonly<unknown[]>
  setFieldValue: (field: keyof typeof SourceFields.Type, value: string) => void
}

export const useNewSourceFields = (): SourceFormFields => {
  const form = useForm({
    defaultValues: { name: '', description: '', origins: '' },
    validators: {
      onMount: validator,
      onChange: validator,
    },
  })
  const { name, description, origins } = useSelector(form.store, (state) => state.values)
  const valid = useSelector(form.store, (state) => state.isValid)
  const validationErrors = useSelector(form.store, (state) => [
    state.fieldMeta.name?.errors,
    state.fieldMeta.description?.errors,
    state.fieldMeta.origins?.errors,
  ])
  return { name, description, origins, valid, validationErrors, setFieldValue: form.setFieldValue }
}
