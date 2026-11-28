'use client'

import { useCallback } from 'react'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { Button } from '@/components/ui/button.tsx'

import type { Token } from './types.ts'

export interface RevokeState {
  id: string | undefined
  busy: boolean
  error: string | undefined
  select: (id: string) => void
  cancel: () => void
  confirm: (id: string) => void
}

export const TokenRevokeControl = ({ token, state }: { token: Token; state: RevokeState }): JSX.Element => {
  const { cancel: handleCancel, confirm, select } = state
  const handleConfirm = useCallback(() => {
    confirm(token.id)
  }, [confirm, token.id])
  const handleSelect = useCallback(() => {
    select(token.id)
  }, [select, token.id])
  if (state.id === token.id) {
    return (
      <span className='inline-flex gap-[0.375rem] items-center flex-wrap'>
        <span className='text-[0.8rem] text-text-muted'>Revoke?</span>
        <Button variant='danger' size='sm' disabled={state.busy} onClick={handleConfirm}>
          {state.busy ? '…' : 'Yes'}
        </Button>
        <Button variant='outline' size='sm' disabled={state.busy} onClick={handleCancel}>
          No
        </Button>
        {isNonEmptyText(state.error) && (
          <span role='alert' className='text-danger-text text-xs'>
            {state.error}
          </span>
        )}
      </span>
    )
  }
  return (
    <Button
      variant='outline'
      size='sm'
      // oxlint-disable-next-line react/forbid-component-props -- Mark token revocation as a destructive action.
      className='text-danger-text border-danger-border'
      disabled={state.busy}
      onClick={handleSelect}
    >
      Revoke
    </Button>
  )
}
