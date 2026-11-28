'use client'

import { useCallback } from 'react'
import type { JSX, ReactNode } from 'react'

import { Dialog as PrimitiveDialog, DialogContent, DialogTitle } from '@/components/generated/dialog.tsx'

export interface DialogProps {
  open: boolean
  onClose: () => void
  ariaLabel?: string
  title?: string
  class?: string
  className?: string
  children: ReactNode
}

/**
 * Base UI owns portals, modal focus, dismissal, and scroll locking.
 *
 * @param {DialogProps} props Controlled visibility, close handling, labels, styles, and dialog content.
 * @returns {JSX.Element} The Base UI dialog with the caller's body and accessible title.
 */
export const Dialog = ({
  open,
  onClose,
  ariaLabel,
  title,
  class: legacyClass,
  className,
  children,
}: DialogProps): JSX.Element => {
  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        onClose()
      }
    },
    [onClose],
  )
  return (
    <PrimitiveDialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        aria-label={ariaLabel}
        // oxlint-disable-next-line react/forbid-component-props -- Keep viewport height, scrolling and caller width overrides on the portaled dialog content.
        className={['max-h-[80dvh] overflow-y-auto sm:max-w-[480px]', legacyClass, className].filter(Boolean).join(' ')}
      >
        <DialogTitle
          // oxlint-disable-next-line react/forbid-component-props -- Keep the accessible dialog title available to screen readers without adding a visible heading.
          className='sr-only'
        >
          {title ?? ariaLabel ?? 'Dialog'}
        </DialogTitle>
        {children}
      </DialogContent>
    </PrimitiveDialog>
  )
}
