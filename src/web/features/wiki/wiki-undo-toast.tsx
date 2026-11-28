'use client'

import { Predicate, Result, String } from 'effect'
import { useCallback, useEffect, useState } from 'react'
import type { JSX } from 'react'

import { asyncEventHandler } from '@/async-event-handler.ts'
import { Button } from '@/components/ui/button.tsx'

// PROJ-807: state for the "page moved to trash" toast shown after a delete, with an
// Undo action wired to the existing trash-undelete endpoint.
export interface UndoToast {
  id: string
  message: string
  /** The undo itself. Only a rejection here is reported as "Undo failed". */
  undo: () => Promise<string>
  /**
   * Best-effort follow-up once `undo` has succeeded (refresh the tree, go back to the
   * page), given what `undo` resolved to. Its failures are swallowed: the page is
   * already restored, so "Undo failed" would be false.
   */
  afterUndo?: (result: string) => void | Promise<void>
}

/*
 * PROJ-807: shown after deleting a page. No existing toast utility in apps/web/src —
 * this is deliberately minimal (a fixed-position bar, not a general-purpose stack)
 * rather than introducing a new shared abstraction for a single call site.
 */
const UNDO_TOAST_TIMEOUT_MS = 8000

const undoChange = async function undoChange(toast: UndoToast): Promise<Result.Result<string, unknown>> {
  try {
    return Result.succeed(await toast.undo())
  } catch (error) {
    return Result.fail(error)
  }
}

const UndoToastBar = ({ toast, onDismiss }: { toast: UndoToast; onDismiss: () => void }): JSX.Element => {
  const [undoing, setUndoing] = useState(false)
  const [undoError, setUndoError] = useState<string>()
  const [hovered, setHovered] = useState(false)
  const [focusWithin, setFocusWithin] = useState(false)
  /*
   * Don't pull the toast out from under someone who is reading it, reaching for Undo
   * with a keyboard, or waiting on an Undo already in progress. Any of those resets the
   * countdown; it restarts in full once they're all false again.
   */
  const paused = undoing || hovered || focusWithin

  useEffect((): (() => void) | undefined => {
    if (paused) {
      return undefined
    }
    const timer = setTimeout(onDismiss, UNDO_TOAST_TIMEOUT_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [paused, onDismiss])

  const onMouseEnter = useCallback((): void => {
    setHovered(true)
  }, [])
  const onMouseLeave = useCallback((): void => {
    setHovered(false)
  }, [])
  const onFocus = useCallback((): void => {
    setFocusWithin(true)
  }, [])
  const onBlur = useCallback((event: React.FocusEvent<HTMLDivElement>): void => {
    const next = event.relatedTarget
    if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
      setFocusWithin(false)
    }
  }, [])

  const current = toast

  const handleUndo = async function handleUndo(): Promise<void> {
    setUndoing(true)
    setUndoError(undefined)
    const result = await undoChange(current)
    if (Result.isFailure(result)) {
      setUndoError(`Undo failed: ${globalThis.String(result.failure)}`)
      setUndoing(false)
      return
    }
    onDismiss()
    try {
      await current.afterUndo?.(result.success)
    } catch {
      // The undo itself succeeded — a failed refresh afterwards isn't an undo failure.
    }
  }

  return (
    <div
      className={[
        'fixed bottom-4 left-1/2 -translate-x-1/2 z-[200] flex items-center gap-3',
        'bg-surface border border-border rounded shadow-lg px-4 py-3 text-sm text-text-base',
      ].join(' ')}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onFocus={onFocus}
      onBlur={onBlur}
    >
      <output>{undoError ?? current.message}</output>
      {(Predicate.isNullish(undoError) || String.isEmpty(undoError)) && (
        <Button variant='outline' size='sm' onClick={asyncEventHandler(handleUndo)} disabled={undoing}>
          {undoing ? 'Undoing…' : 'Undo'}
        </Button>
      )}
      <button
        type='button'
        aria-label='Dismiss'
        className='bg-transparent border-none cursor-pointer text-text-muted'
        onClick={onDismiss}
      >
        ×
      </button>
    </div>
  )
}

/*
 * Each toast gets its own UndoToastBar instance (keyed when deletion succeeds), so undo/hover/
 * focus state always starts fresh — no reset effect that could race a hover or focus
 * arriving before it runs.
 */
export const UndoToastView = ({
  toast,
  onDismiss,
}: {
  toast: UndoToast | undefined
  onDismiss: () => void
}): undefined | JSX.Element => {
  if (!toast) {
    return undefined
  }
  return <UndoToastBar key={toast.id} toast={toast} onDismiss={onDismiss} />
}
