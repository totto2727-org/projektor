'use client'
import { Array, Effect, identity } from 'effect'
import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import type { JSX, ReactNode } from 'react'

import { nativeErrorMessageOr } from '#contracts/error-message.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { unwrapResult } from '@/client/functions.ts'
import { Button } from '@/components/ui/button.tsx'
import { Select } from '@/components/ui/select.tsx'
import { updateIssue } from '@/features/issues/actions.ts'
import type { Issue, TaskStatus } from '@/features/issues/components/board-utils.ts'
import { PRIORITY_OPTIONS } from '@/features/issues/utils/issue-utils.ts'

const BULK_PRIORITY_OPTIONS = [{ label: 'Change priority', value: '' }, ...PRIORITY_OPTIONS]
const Selection = createContext<
  | {
      selected: ReadonlySet<string>
      toggle: (id: string, checked: boolean) => void
    }
  | undefined
>(undefined)

interface BulkIssueUpdates {
  busy: boolean
  error: string | undefined
  change: (changes: { statusId: string } | { priority: string }) => Promise<void>
}

const useBulkIssueUpdates = (
  selected: ReadonlySet<string>,
  workspaceSlug: string,
  clearSelection: () => void,
): BulkIssueUpdates => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const change = useCallback(
    async (changes: { statusId: string } | { priority: string }): Promise<void> => {
      const ids = [...selected]
      setBusy(true)
      setError(undefined)
      try {
        const updates = Effect.forEach(
          ids,
          (id) =>
            Effect.tryPromise({
              try: async () => unwrapResult(await updateIssue({ workspaceSlug, issueId: id, patch: changes })),
              catch: identity,
            }),
          { discard: true },
        )
        // oxlint-disable-next-line rules/no-effect-runtime-run -- Run the selected updates once per toolbar action so its first failure reaches the alert and leaves the selection intact.
        await Effect.runPromise(updates)
        clearSelection()
      } catch (currentError) {
        setError(`Bulk update failed: ${nativeErrorMessageOr(currentError, String)}`)
      }
      setBusy(false)
    },
    [selected, workspaceSlug, clearSelection],
  )
  return { busy, error, change }
}

export const IssueSelectionControl = ({
  issue,
}: {
  issue: Pick<Issue, 'id' | 'number' | 'project_key' | 'title'>
}): false | JSX.Element => {
  const selection = useContext(Selection)
  const toggle = selection?.toggle
  const onSelectionChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      toggle?.(issue.id, event.currentTarget.checked)
    },
    [toggle, issue.id],
  )
  if (!selection) {
    return false
  }
  return (
    <input
      type='checkbox'
      aria-label={`Select ${issue.project_key ?? 'issue'}-${issue.number}`}
      checked={selection.selected.has(issue.id)}
      onChange={onSelectionChange}
      className='mr-2 accent-accent'
    />
  )
}
export const IssueBulkProvider = ({
  children,
  issues,
  statuses,
  workspaceSlug,
}: {
  children: ReactNode
  issues: Readonly<Issue[]>
  statuses: Readonly<TaskStatus[]>
  workspaceSlug: string
}): JSX.Element => {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const toggle = useCallback((id: string, checked: boolean): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (checked) {
        next.add(id)
      } else {
        next.delete(id)
      }
      return next
    })
  }, [])
  const clearSelection = useCallback((): void => {
    setSelected(new Set())
  }, [])
  const statusOptions = useMemo(
    () => [{ label: 'Change status', value: '' }, ...statuses.map(({ id, name }) => ({ label: name, value: id }))],
    [statuses],
  )
  const selection = useMemo(() => ({ selected, toggle }), [selected, toggle])
  const { busy, error, change } = useBulkIssueUpdates(selected, workspaceSlug, clearSelection)
  const selectAllLoaded = useCallback((): void => {
    setSelected(new Set(issues.map((issue) => issue.id)))
  }, [issues])
  const applyStatus = useCallback(
    (value: string): void => {
      if (value) {
        void change({ statusId: value })
      }
    },
    [change],
  )
  const applyPriority = useCallback(
    (value: string): void => {
      if (value) {
        void change({ priority: value })
      }
    },
    [change],
  )
  const renderBulkSelectionActions = (): JSX.Element => (
    <>
      <span>{selected.size} selected</span>
      <Select value='' options={statusOptions} onChange={applyStatus} disabled={busy} ariaLabel='Bulk status' />
      <Select
        value=''
        options={BULK_PRIORITY_OPTIONS}
        onChange={applyPriority}
        disabled={busy}
        ariaLabel='Bulk priority'
      />
      <Button variant='outline' size='sm' onClick={clearSelection} disabled={busy}>
        Clear selection
      </Button>
    </>
  )

  return (
    <Selection.Provider value={selection}>
      <div className='flex items-center gap-2 flex-wrap text-sm mb-3' role='toolbar' aria-label='Bulk issue actions'>
        <Button
          variant='outline'
          size='sm'
          onClick={selectAllLoaded}
          disabled={busy || Array.isReadonlyArrayEmpty(issues)}
        >
          Select all loaded
        </Button>
        {Boolean(selected.size) && renderBulkSelectionActions()}
        {isNonEmptyText(error) && (
          <p role='alert' className='text-danger-text'>
            {error}
          </p>
        )}
      </div>
      {children}
    </Selection.Provider>
  )
}
