'use client'

import { useForm } from '@tanstack/react-form'
import { Schema } from 'effect'
import { useActionState, useRef, useState } from 'react'
import type { JSX } from 'react'

import { hasSingleItem } from '#contracts/item-count.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { FormErrors } from '@/features/planning/form-ui.tsx'
import { useFormDefaults } from '@/hooks/use-form-defaults.ts'

import { createToken, revokeToken } from './actions.ts'
import { CreateTokenInputSchema } from './input-schemas.ts'
import { NewTokenPanel } from './new-token-panel.tsx'
import type { RevokeState } from './token-revoke-control.tsx'
import { TokenTable } from './token-table.tsx'
import type { Token } from './types.ts'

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

const tokenValidator = Schema.toStandardSchemaV1(CreateTokenInputSchema)

const useTokenRevocation = (workspaceSlug: string): RevokeState => {
  const [revokeId, setRevokeId] = useState<string>()
  const [revoking, setRevoking] = useState(false)
  const [revokeError, setRevokeError] = useState<string>()
  const revoke = async function revoke(id: string): Promise<void> {
    if (revoking) {
      return
    }
    setRevoking(true)
    setRevokeError(undefined)
    try {
      unwrapResult(await revokeToken({ workspaceSlug, tokenId: id }))
      setRevokeId(undefined)
    } catch (currentError) {
      setRevoking(false)
      setRevokeError(String(currentError))
      return
    }
    setRevoking(false)
  }
  return {
    id: revokeId,
    busy: revoking,
    error: revokeError,
    select: (id) => {
      setRevokeId(id)
      setRevokeError(undefined)
    },
    cancel: () => {
      setRevokeId(undefined)
    },
    confirm: asyncEventHandler(revoke),
  }
}

/**
 * The one-time secret is client-only mutation state. The token list always comes from SSR.
 *
 * @param {{ workspaceSlug: string; initialTokens: Token[]; mcpUrl: string | null; mcpCommandTemplate?: string | null }} props The workspace, server-supplied token list, and optional MCP command template.
 * @returns {JSX.Element} The token list and controls for creating and revoking tokens.
 */
export const TokenManager = ({
  workspaceSlug,
  initialTokens: tokens,
  mcpCommandTemplate = null,
}: {
  workspaceSlug: string
  initialTokens: Token[]
  mcpUrl: string | null
  mcpCommandTemplate?: string | null
}): JSX.Element => {
  const [showCreate, setShowCreate] = useState(false)
  const state = useTokenRevocation(workspaceSlug)
  const [createResult, createAction, creating] = useActionState(createToken, null)
  const [dismissedResult, setDismissedResult] = useState<typeof createResult>()
  const visibleResult = createResult === dismissedResult ? undefined : createResult
  const error = visibleResult?.ok === false ? visibleResult.message : undefined
  const inputRef = useRef<HTMLInputElement>(null)
  const defaults = useFormDefaults(() => ({
    workspaceSlug,
    name: '',
    scope: 'readwrite' as 'read' | 'readwrite',
    expiry: '',
  }))
  const form = useForm({
    defaultValues: defaults,
    validators: { onMount: tokenValidator, onChange: tokenValidator, onSubmit: tokenValidator },
  })
  const open = function open(): void {
    setShowCreate(true)
    form.reset()
    setDismissedResult(createResult)
    setTimeout(() => inputRef.current?.focus(), 0)
  }
  const close = function close(): void {
    setShowCreate(false)
    setDismissedResult(createResult)
  }
  interface TokenScopeField {
    state: { value: (typeof defaults)['scope'] }
    handleBlur: () => void
    handleChange: (value: (typeof defaults)['scope']) => void
  }

  const renderTokenScopeOptions = (field: TokenScopeField): JSX.Element => (
    <>
      <label className='flex items-center gap-2 cursor-pointer text-sm text-text-base'>
        <input
          type='radio'
          name='scope'
          value='readwrite'
          checked={field.state.value === 'readwrite'}
          disabled={creating}
          onBlur={field.handleBlur}
          onChange={() => {
            field.handleChange('readwrite')
          }}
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
          onChange={() => {
            field.handleChange('read')
          }}
        />
        Read-only
      </label>
    </>
  )

  const renderTokenScopeField = (): JSX.Element => <form.Field name='scope'>{renderTokenScopeOptions}</form.Field>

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
            onChange={(event) => {
              field.handleChange(event.currentTarget.value)
            }}
            disabled={creating}
            required
            maxLength={100}
          />
        )}
      </form.Field>
    </div>
  )

  const renderTokenScope = (): JSX.Element => (
    <div className='flex flex-col gap-1 mb-[0.875rem]'>
      <span className='text-[0.8rem] font-semibold text-text-muted'>Scope</span>
      <div className='flex flex-col gap-[0.375rem]'>{renderTokenScopeField()}</div>
    </div>
  )

  const renderTokenExpiryField = (): JSX.Element => (
    <div className='flex flex-col gap-1 mb-[0.875rem]'>
      <label className='text-[0.8rem] font-semibold text-text-muted' htmlFor='tok-expiry'>
        Expires in (days, optional)
      </label>
      <form.Field name='expiry'>
        {(field) => (
          <Input
            id='tok-expiry'
            name='expiry'
            className='sm:max-w-[240px]'
            type='number'
            min={1}
            max={365}
            placeholder='e.g. 90 (leave blank for no expiry)'
            value={field.state.value}
            disabled={creating}
            onBlur={field.handleBlur}
            onChange={(event) => {
              field.handleChange(event.currentTarget.value)
            }}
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
      {renderTokenScope()}
      {renderTokenExpiryField()}
      {isNonEmptyText(error) && (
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

  const renderTokenCreateForm = (): JSX.Element => (
    <form action={createAction}>
      <input type='hidden' name='workspaceSlug' value={workspaceSlug} />
      <form.Subscribe<TokenFormStatus<typeof form.state.errors>> selector={selectTokenFormStatus}>
        {renderTokenFormFields}
      </form.Subscribe>
    </form>
  )

  return (
    <div>
      <div className='flex justify-between items-center mb-5'>
        <p className='m-0 text-sm text-text-muted'>
          {tokens.length} token{hasSingleItem(tokens) ? '' : 's'}
        </p>
        {!showCreate && (
          <Button variant='primary' size='sm' onClick={open}>
            + New token
          </Button>
        )}
      </div>
      {showCreate && (
        <div className='mb-6 px-5 py-4 bg-surface border border-border rounded-lg'>
          {visibleResult?.ok === true ? (
            <NewTokenPanel token={visibleResult.value} template={mcpCommandTemplate} onDone={close} />
          ) : (
            renderTokenCreateForm()
          )}
        </div>
      )}
      <TokenTable tokens={tokens} state={state} />
    </div>
  )
}
