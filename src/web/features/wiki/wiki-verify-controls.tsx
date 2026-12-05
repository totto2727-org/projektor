'use client'

import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { Button } from '@/components/ui/button.tsx'

export const WikiVerifyControls = ({
  hasVerificationSignal,
  onVerify,
  verifying,
  verifyError,
  isPublicViewer,
}: {
  hasVerificationSignal: boolean
  onVerify: () => void
  verifying: boolean
  verifyError: string | undefined
  isPublicViewer: boolean
}): JSX.Element => (
  <>
    {hasVerificationSignal && !isPublicViewer && (
      <Button variant='outline' size='sm' onClick={onVerify} disabled={verifying}>
        {verifying ? 'Verifying…' : 'Verify'}
      </Button>
    )}
    {isNonEmptyText(verifyError) && (
      <span role='alert' className='text-danger-text'>
        {verifyError}
      </span>
    )}
  </>
)
