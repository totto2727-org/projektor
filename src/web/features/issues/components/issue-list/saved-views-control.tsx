'use client'
import { Array } from 'effect'
import { useCallback, useRef } from 'react'
import type { InputEvent, JSX, KeyboardEvent } from 'react'

import { asyncEventHandler } from '@/async-event-handler.ts'
import { Button } from '@/components/generated/button.tsx'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/generated/dropdown-menu.tsx'

import type { useSavedViews } from './use-saved-views.ts'

type Saved = ReturnType<typeof useSavedViews>

const savedViewsButton = <Button variant='outline' aria-label='Saved views' />

/*
 * Standard menu items keep selection and deletion keyboard-accessible without
 * nesting action buttons inside a Select option or maintaining a custom menu.
 */
const ViewsMenu = ({ saved }: { saved: Saved }): undefined | JSX.Element => {
  const { savedViews, activeViewName, applyView, deleteView } = saved
  if (Array.isArrayEmpty(savedViews)) {
    return undefined
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={savedViewsButton}>{activeViewName ?? 'Views'}</DropdownMenuTrigger>
      <DropdownMenuContent>
        {savedViews.map((view) => (
          <DropdownMenuItem
            key={view.name}
            // oxlint-disable-next-line react-perf/jsx-no-new-function-as-prop -- Each menu item applies its own current saved view.
            onClick={() => {
              applyView(view)
            }}
          >
            {view.name}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        {savedViews.map((view) => (
          <DropdownMenuItem
            key={view.name}
            variant='destructive'
            // oxlint-disable-next-line react-perf/jsx-no-new-function-as-prop -- Each menu item deletes its own current saved view.
            onClick={() => {
              deleteView(view.name)
            }}
          >
            Delete view {view.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const SaveViewControl = ({ saved }: { saved: Saved }): JSX.Element => {
  const { showSaveInput, setShowSaveInput, saveViewName, setSaveViewName, doSaveView } = saved

  const cancelSave = useCallback((): void => {
    setSaveViewName('')
    setShowSaveInput(false)
  }, [setSaveViewName, setShowSaveInput])

  const restoreFocus = useRef(false)
  const restoreTrigger = useCallback((button: HTMLButtonElement | null): void => {
    if (button && restoreFocus.current) {
      restoreFocus.current = false
      if (button.ownerDocument.activeElement === button.ownerDocument.body) {
        button.focus()
      }
    }
  }, [])
  const openSaveInput = useCallback((): void => {
    restoreFocus.current = true
    setShowSaveInput(true)
  }, [setShowSaveInput])
  const changeViewName = useCallback(
    (event: InputEvent<HTMLInputElement>): void => {
      setSaveViewName(event.currentTarget.value)
    },
    [setSaveViewName],
  )
  const handleSaveKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>): void => {
      if (event.key === 'Enter') {
        void doSaveView()
      }
      if (event.key === 'Escape') {
        cancelSave()
      }
    },
    [doSaveView, cancelSave],
  )
  if (!showSaveInput) {
    return (
      <button
        type='button'
        ref={restoreTrigger}
        onClick={openSaveInput}
        className='py-1 px-[0.625rem] rounded-full border border-border bg-bg text-text-muted cursor-pointer text-[0.8rem]'
      >
        Save view
      </button>
    )
  }

  return (
    <div className='flex items-center gap-1'>
      <input
        type='text'
        value={saveViewName}
        onInput={changeViewName}
        onKeyDown={handleSaveKeyDown}
        placeholder='View name…'
        aria-label='View name'
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- Keyboard activation replaces the trigger with this field.
        autoFocus
        className='py-1 px-[0.625rem] border border-border rounded bg-bg text-text-base text-[0.8rem] outline-hidden w-32'
      />
      <button
        type='button'
        onClick={asyncEventHandler(doSaveView)}
        className='py-1 px-[0.625rem] rounded border border-border bg-bg text-text-base text-[0.8rem] cursor-pointer'
      >
        Save
      </button>
      <button
        type='button'
        aria-label='Cancel save view'
        onClick={cancelSave}
        className='bg-transparent border-none text-text-muted cursor-pointer text-base px-1 leading-none'
      >
        ×
      </button>
    </div>
  )
}

/**
 * Views dropdown (apply/delete saved views) + the "Save view" button/input.
 *
 * @param {{ saved: Saved }} props The saved view state and its actions for the issue list.
 * @returns {JSX.Element} The saved views menu and the save control.
 */
export const SavedViewsControl = ({ saved }: { saved: Saved }): JSX.Element => (
  <>
    <ViewsMenu saved={saved} />
    <SaveViewControl saved={saved} />
  </>
)
