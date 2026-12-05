'use client'

import { Predicate, String } from 'effect'
import { useCallback } from 'react'
import type { ChangeEvent, JSX, RefObject } from 'react'

import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { FormErrors } from '@/features/planning/form-ui.tsx'

import type { TokenForm } from './token-create-control.tsx'

interface TokenFormStatus<Errors> {
  canSubmit: boolean
  errors: Errors
  isDirty: boolean
}

const selectTokenFormStatus = <Errors,>({
  canSubmit,
  errors,
  isDirty,
}: TokenFormStatus<Errors>): TokenFormStatus<Errors> => ({
  canSubmit,
  errors,
  isDirty,
})

const TokenExpiryField = ({ form, creating }: { form: TokenForm; creating: boolean }): JSX.Element => {
  const changeExpiry = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      form.setFieldValue('expiry', event.currentTarget.value)
    },
    [form],
  )
  return (
    <div className='flex flex-col gap-1 mb-[0.875rem]'>
      <label className='text-[0.8rem] font-semibold text-text-muted' htmlFor='tok-expiry'>
        Expires in (days, optional)
      </label>
      <form.Field name='expiry'>
        {(field) => (
          <Input
            id='tok-expiry'
            name='expiry'
            // oxlint-disable-next-line react/forbid-component-props -- Limit the optional expiry field width on larger screens.
            className='sm:max-w-[240px]'
            type='number'
            min={1}
            max={365}
            placeholder='e.g. 90 (leave blank for no expiry)'
            value={field.state.value}
            disabled={creating}
            onBlur={field.handleBlur}
            onChange={changeExpiry}
          />
        )}
      </form.Field>
    </div>
  )
}

interface TokenScopeField {
  state: { value: 'read' | 'readwrite' }
  handleBlur: () => void
}

const renderTokenScopeOptions = (
  field: TokenScopeField,
  creating: boolean,
  changeScope: (event: ChangeEvent<HTMLInputElement>) => void,
): JSX.Element => (
  <>
    <label className='flex items-center gap-2 cursor-pointer text-sm text-text-base'>
      <input
        type='radio'
        name='scope'
        value='readwrite'
        checked={field.state.value === 'readwrite'}
        disabled={creating}
        onBlur={field.handleBlur}
        onChange={changeScope}
      />
      Read + Write (recommended)
    </label>
    <label className='flex items-center gap-2 cursor-pointer text-sm text-text-base'>
      <input
        type='radio'
        name='scope'
        value='read'
        checked={field.state.value === 'read'}
        disabled={creating}
        onBlur={field.handleBlur}
        onChange={changeScope}
      />
      Read-only
    </label>
  </>
)

const TokenScope = ({ form, creating }: { form: TokenForm; creating: boolean }): JSX.Element => {
  const changeScope = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const { value } = event.currentTarget
      if (value === 'read' || value === 'readwrite') {
        form.setFieldValue('scope', value)
      }
    },
    [form],
  )
  return (
    <div className='flex flex-col gap-1 mb-[0.875rem]'>
      <span className='text-[0.8rem] font-semibold text-text-muted'>Scope</span>
      <div className='flex flex-col gap-[0.375rem]'>
        <form.Field name='scope'>{(field) => renderTokenScopeOptions(field, creating, changeScope)}</form.Field>
      </div>
    </div>
  )
}

export const TokenCreateForm = ({
  form,
  inputRef,
  creating,
  error,
  close,
  createAction,
  workspaceSlug,
}: {
  form: TokenForm
  inputRef: RefObject<HTMLInputElement | null>
  creating: boolean
  error: string | undefined
  close: () => void
  createAction: (data: FormData) => void
  workspaceSlug: string
}): JSX.Element => {
  const changeName = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      form.setFieldValue('name', event.currentTarget.value)
    },
    [form],
  )
  const renderTokenNameField = (): JSX.Element => (
    <div className='flex flex-col gap-1 mb-[0.875rem]'>
      <label className='text-[0.8rem] font-semibold text-text-muted' htmlFor='tok-name'>
        Name *
      </label>
      <form.Field name='name'>
        {(field) => (
          <Input
            inputRef={inputRef}
            id='tok-name'
            name='name'
            type='text'
            placeholder='e.g. Claude Code agent'
            value={field.state.value}
            onBlur={field.handleBlur}
            onChange={changeName}
            disabled={creating}
            required
            maxLength={100}
          />
        )}
      </form.Field>
    </div>
  )

  const renderTokenFormFields = ({
    canSubmit,
    errors,
    isDirty,
  }: TokenFormStatus<typeof form.state.errors>): JSX.Element => (
    <>
      <h3 className='m-0 mb-4 text-base font-semibold text-text-base'>New API token</h3>
      {renderTokenNameField()}
      <TokenScope form={form} creating={creating} />
      <TokenExpiryField form={form} creating={creating} />
      {Predicate.isNotNullish(error) && String.isNonEmpty(error) && (
        <p role='alert' className='text-danger-text text-[0.8rem] m-0 mb-3'>
          {error}
        </p>
      )}
      <div className='flex gap-2'>
        {isDirty && <FormErrors errors={errors} />}
        <Button type='submit' variant='primary' size='sm' disabled={creating || !canSubmit}>
          {creating ? 'Creating…' : 'Create token'}
        </Button>
        <Button variant='outline' size='sm' disabled={creating} onClick={close}>
          Cancel
        </Button>
      </div>
    </>
  )

  return (
    <form action={createAction}>
      <input type='hidden' name='workspaceSlug' value={workspaceSlug} />
      <form.Subscribe<TokenFormStatus<typeof form.state.errors>> selector={selectTokenFormStatus}>
        {renderTokenFormFields}
      </form.Subscribe>
    </form>
  )
}
