'use client'
import { useForm, useSelector } from '@tanstack/react-form'
import type { DeepValue, FormValidateOrFn, FormAsyncValidateOrFn, ReactFormExtendedApi } from '@tanstack/react-form'
import type { Types } from 'effect'
import { Predicate, Schema } from 'effect'
import { useRef } from 'react'
import type { Dispatch, SetStateAction } from 'react'

import { MAX_ISSUE_BODY_LENGTH, MAX_ISSUE_COMMENT_LENGTH, MAX_ISSUE_TITLE_LENGTH } from '#contracts/issue-limits.ts'

type IssueValidator<V> = ReturnType<typeof Schema.toStandardSchemaV1<Schema.Codec<unknown, NoInfer<V>>>>
type SyncValidator<V> = FormValidateOrFn<V> | undefined
type AsyncValidator<V> = FormAsyncValidateOrFn<V> | undefined
interface IssueForm<V> {
  form: ReactFormExtendedApi<
    V,
    SyncValidator<V>,
    IssueValidator<V>,
    AsyncValidator<V>,
    SyncValidator<V>,
    AsyncValidator<V>,
    IssueValidator<V>,
    AsyncValidator<V>,
    SyncValidator<V>,
    AsyncValidator<V>,
    AsyncValidator<V>,
    unknown
  >
  values: V
  isValid: boolean
  field: <K extends keyof V & string>(name: K) => [V[K], Dispatch<SetStateAction<V[K]>>]
  validate: () => Promise<boolean>
}

export const Text = Schema.String
export const RequiredText = Schema.String.check(Schema.isPattern(/\S/u, { toJsonSchema: () => [{}, true] }))
export const TitleText = RequiredText.check(Schema.isMaxLength(MAX_ISSUE_TITLE_LENGTH))
export const BodyText = Text.check(Schema.isMaxLength(MAX_ISSUE_BODY_LENGTH))
export const CommentText = RequiredText.check(Schema.isMaxLength(MAX_ISSUE_COMMENT_LENGTH))
export const Priority = Schema.Literals(['urgent', 'high', 'medium', 'low', 'none'])
export const IssueReference = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9]*-\d+$/u, { toJsonSchema: () => [{}, true] }),
)
export const PointsText = Schema.String.check(
  Schema.isPattern(/^(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)?$/u, { toJsonSchema: () => [{}, true] }),
)
export const UrlText = Schema.URLFromString

/**
 * TanStack owns editable values and Effect owns validation. Canonical DTO refreshes never reset unsaved input.
 *
 * @param {Values} defaultValues The initial editable form values.
 * @param {Schema.Codec<unknown, NoInfer<Values>>} schema The Effect codec used to validate changes and submissions.
 * @returns {ReturnType<typeof useIssueForm>} The form state, typed field controls, and submit validation.
 */
export const useIssueForm = function useIssueForm<Values extends Record<string, unknown>>(
  defaultValues: Values,
  schema: Schema.Codec<unknown, NoInfer<Values>>,
): Types.Simplify<IssueForm<Values>> {
  const validator = Schema.toStandardSchemaV1(schema)
  const form = useForm({
    defaultValues,
    validators: { onChange: validator, onSubmit: validator },
  })
  const values = useSelector(form.store, (state) => state.values)
  const isValid = useSelector(form.store, (state) => state.isValid)
  const setters = useRef(new Map<string, (next: unknown) => void>())
  const field = function field<Key extends keyof Values & string>(
    name: Key,
  ): [Values[Key], Dispatch<SetStateAction<Values[Key]>>] {
    let setter = setters.current.get(name)
    if (!setter) {
      setter = (next: unknown) => {
        const value = Predicate.isFunction(next)
          ? (next as (previous: Values[Key]) => Values[Key])(form.state.values[name])
          : (next as Values[Key])
        form.setFieldValue(name, value as DeepValue<Values, Key>)
      }
      setters.current.set(name, setter)
    }
    return [values[name], setter]
  }
  const validate = async function validate(): Promise<boolean> {
    await form.validate('submit')
    return form.state.isValid
  }
  return { form, values, isValid, field, validate }
}
