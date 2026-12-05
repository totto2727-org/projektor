'use client'

import { useForm } from '@tanstack/react-form'
import type { FormAsyncValidateOrFn, FormValidateOrFn } from '@tanstack/react-form'
import { Schema } from 'effect'
import { useActionState, useCallback, useRef, useState } from 'react'
import type { JSX } from 'react'

import { Button } from '@/components/ui/button.tsx'
import { useFormDefaults } from '@/hooks/use-form-defaults.ts'

import { createToken } from './actions.ts'
import { CreateTokenInputSchema } from './input-schemas.ts'
import { NewTokenPanel } from './new-token-panel.tsx'
import { TokenCreateForm } from './token-create-fields.tsx'

const NEXT_TASK_DELAY_MS = 0

const tokenValidator = Schema.toStandardSchemaV1(CreateTokenInputSchema)

const useTokenForm = (workspaceSlug: string): TokenForm => {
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
  return form
}

interface TokenValues {
  workspaceSlug: string
  name: string
  scope: (typeof CreateTokenInputSchema.Type)['scope']
  expiry: string
}
type TokenValidator = typeof tokenValidator
type OptionalAsyncValidator = FormAsyncValidateOrFn<TokenValues> | undefined
type OptionalValidator = FormValidateOrFn<TokenValues> | undefined
export type TokenForm = ReturnType<
  typeof useForm<
    TokenValues,
    TokenValidator,
    TokenValidator,
    OptionalAsyncValidator,
    OptionalValidator,
    OptionalAsyncValidator,
    TokenValidator,
    OptionalAsyncValidator,
    OptionalValidator,
    OptionalAsyncValidator,
    OptionalAsyncValidator,
    unknown
  >
>

export const useTokenCreation = (
  workspaceSlug: string,
  mcpCommandTemplate?: string | null,
): {
  createButton: JSX.Element | undefined
  createPanel: JSX.Element | undefined
} => {
  const [showCreate, setShowCreate] = useState(false)
  const [createResult, createAction, creating] = useActionState(createToken, undefined)
  const [dismissedResult, setDismissedResult] = useState<typeof createResult>()
  const visibleResult = createResult === dismissedResult ? undefined : createResult
  const error = visibleResult?.ok === false ? visibleResult.message : undefined
  const inputRef = useRef<HTMLInputElement>(null)
  const form = useTokenForm(workspaceSlug)
  const open = useCallback(() => {
    setShowCreate(true)
    form.reset()
    setDismissedResult(createResult)
    setTimeout(() => inputRef.current?.focus(), NEXT_TASK_DELAY_MS)
  }, [createResult, form])
  const close = useCallback(() => {
    setShowCreate(false)
    setDismissedResult(createResult)
  }, [createResult])
  return {
    createButton: showCreate ? undefined : (
      <Button variant='primary' size='sm' onClick={open}>
        + New token
      </Button>
    ),
    createPanel: showCreate ? (
      <div className='mb-6 px-5 py-4 bg-surface border border-border rounded-lg'>
        {visibleResult?.ok === true ? (
          <NewTokenPanel token={visibleResult.value} template={mcpCommandTemplate} onDone={close} />
        ) : (
          <TokenCreateForm
            form={form}
            inputRef={inputRef}
            creating={creating}
            error={error}
            close={close}
            createAction={createAction}
            workspaceSlug={workspaceSlug}
          />
        )}
      </div>
    ) : undefined,
  }
}
