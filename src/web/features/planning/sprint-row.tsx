'use client'

import { useCallback, useMemo, useState } from 'react'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { Badge } from '@/components/ui/badge.tsx'
import { Button } from '@/components/ui/button.tsx'

import { archiveSprint, setSprintStatus } from './actions.ts'
import { formatUnixDate, sumStoryPoints } from './helpers.ts'
import { MoveIssuesForm } from './move-issues-form.tsx'
import { SprintForm } from './sprint-form.tsx'
import type { Sprint, SprintIssue } from './types.ts'

const CARD = 'px-5 py-4 bg-surface border border-border rounded-lg mb-3 last:mb-0'
const StatusBadge = ({ status }: { status: Sprint['status'] }): JSX.Element => {
  const style = {
    planned: { background: 'var(--surface)', color: 'var(--text-muted)' },
    active: { background: 'var(--sprint-active-bg)', color: 'var(--status-in-progress)' },
    completed: { background: 'var(--sprint-completed-bg)', color: 'var(--status-done)' },
  }[status]
  return (
    // oxlint-disable-next-line react/forbid-component-props -- Badge forwards the sprint status colors and border to its visible slot.
    <Badge className='border border-current font-semibold capitalize' style={style}>
      {status}
    </Badge>
  )
}

interface RowProps {
  sprint: Sprint
  sprints: Readonly<Sprint[]>
  issues: SprintIssue[]
  workspaceSlug: string
  projectId: string
  completeId: string | undefined
  completing: boolean
  completeError: string | undefined
  onStartComplete: (id: string) => void
  onConfirmComplete: (sprint: Sprint) => void
  onCancelComplete: () => void
}

const useSprintRowMutations = function useSprintRowMutations(
  sprint: Sprint,
  workspaceSlug: string,
  projectId: string,
): {
  busy: boolean
  error: string | undefined
  archive: boolean
  clearError: () => void
  openArchive: () => void
  cancelArchive: () => void
  startSprint: () => void
  returnToPlanned: () => void
  archiveConfirmed: () => Promise<void>
} {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [archive, setArchive] = useState(false)
  const run = useCallback(
    async (status: Sprint['status'] | 'archive'): Promise<void> => {
      if (busy) {
        return
      }
      setBusy(true)
      setError(undefined)
      try {
        const result =
          status === 'archive'
            ? await archiveSprint({ workspaceSlug, projectId, sprintId: sprint.id })
            : await setSprintStatus({ workspaceSlug, projectId, sprintId: sprint.id, status })
        unwrapResult(result)
        if (status === 'archive') {
          setArchive(false)
        }
      } catch (currentError) {
        setError(globalThis.String(currentError))
      }
      setBusy(false)
    },
    [busy, projectId, sprint.id, workspaceSlug],
  )
  return {
    busy,
    error,
    archive,
    clearError: useCallback(() => {
      setError(undefined)
    }, []),
    openArchive: () => {
      setArchive(true)
    },
    cancelArchive: () => {
      setArchive(false)
    },
    startSprint: useCallback(() => {
      void run('active')
    }, [run]),
    returnToPlanned: useCallback(() => {
      void run('planned')
    }, [run]),
    archiveConfirmed: async () => run('archive'),
  }
}

const renderSprintFacts = function renderSprintFacts(sprint: Sprint, sprintIssues: SprintIssue[]): JSX.Element {
  const done = sprintIssues.filter((issue) => issue.status_category === 'done')
  return (
    <div className='text-[0.8rem] text-text-muted flex gap-4 flex-wrap mb-2'>
      <span>
        Start: <strong className='text-text-base'>{formatUnixDate(sprint.startDate)}</strong>
      </span>
      <span>
        End: <strong className='text-text-base'>{formatUnixDate(sprint.endDate)}</strong>
      </span>
      <span>
        Issues:{' '}
        <strong className='text-text-base'>
          {done.length}/{sprintIssues.length}
        </strong>
      </span>
      <span>
        Story points:{' '}
        <strong className='text-text-base'>
          {sumStoryPoints(done)}/{sumStoryPoints(sprintIssues)}
        </strong>
      </span>
    </div>
  )
}

const renderSprintStatusActions = function renderSprintStatusActions({
  sprint,
  sprints,
  busy,
  completeId,
  completing,
  completeError,
  onStartComplete,
  onConfirmComplete,
  onCancelComplete,
  startSprint,
  returnToPlanned,
}: Pick<RowProps, 'sprint' | 'sprints' | 'completeId' | 'completing' | 'completeError' | 'onCancelComplete'> & {
  busy: boolean
  startSprint: () => void
  returnToPlanned: () => void
  onStartComplete: () => void
  onConfirmComplete: () => void
}): JSX.Element {
  const renderCompletionPrompt = (): JSX.Element => (
    <span className='inline-flex gap-[0.375rem] items-center flex-wrap'>
      <span className='text-[0.8rem] text-text-muted'>Mark complete?</span>
      <Button variant='danger' size='sm' disabled={completing} onClick={onConfirmComplete}>
        {completing ? '…' : 'Yes, complete'}
      </Button>
      <Button variant='outline' size='sm' disabled={completing} onClick={onCancelComplete}>
        Cancel
      </Button>
      {isNonEmptyText(completeError) && (
        <span role='alert' className='text-danger-text text-xs'>
          {completeError}
        </span>
      )}
    </span>
  )
  return (
    <>
      {sprint.status === 'planned' && (
        <Button
          variant='primary'
          size='sm'
          disabled={busy || sprints.some((other) => other.status === 'active')}
          onClick={startSprint}
        >
          Start sprint
        </Button>
      )}
      {sprint.status === 'active' &&
        (completeId === sprint.id ? (
          renderCompletionPrompt()
        ) : (
          <Button variant='outline' size='sm' disabled={busy} onClick={onStartComplete}>
            Complete sprint
          </Button>
        ))}
      {sprint.status === 'completed' && (
        <Button variant='outline' size='sm' disabled={busy} onClick={returnToPlanned}>
          Return to planned
        </Button>
      )}
    </>
  )
}

const renderSprintArchiveControl = function renderSprintArchiveControl({
  archive,
  busy,
  archiveConfirmed,
  cancelArchive,
  openArchive,
}: {
  archive: boolean
  busy: boolean
  archiveConfirmed: () => Promise<void>
  cancelArchive: () => void
  openArchive: () => void
}): JSX.Element {
  const renderArchivePrompt = (): JSX.Element => (
    <span className='inline-flex gap-2 items-center'>
      <span className='text-[0.8rem] text-text-muted'>Archive sprint? Issues will be unassigned.</span>
      <Button variant='danger' size='sm' disabled={busy} onClick={asyncEventHandler(archiveConfirmed)}>
        Yes, archive
      </Button>
      <Button variant='outline' size='sm' disabled={busy} onClick={cancelArchive}>
        Cancel
      </Button>
    </span>
  )
  if (archive) {
    return renderArchivePrompt()
  }
  return (
    <Button variant='outline' size='sm' disabled={busy} onClick={openArchive}>
      Archive
    </Button>
  )
}

const useSprintRowPanels = (
  clearError: () => void,
): {
  editing: boolean
  moving: boolean
  openEditor: () => void
  closeEditor: () => void
  toggleMoving: () => void
  closeMoving: () => void
} => {
  const [editing, setEditing] = useState(false)
  const [moving, setMoving] = useState(false)
  const closeEditor = useCallback(() => {
    setEditing(false)
  }, [])
  const openEditor = useCallback(() => {
    setEditing(true)
    clearError()
  }, [clearError])
  const toggleMoving = useCallback(() => {
    setMoving((current) => !current)
  }, [])
  const closeMoving = useCallback(() => {
    setMoving(false)
  }, [])
  return { editing, moving, openEditor, closeEditor, toggleMoving, closeMoving }
}

export const SprintRow = ({
  sprint,
  sprints,
  issues,
  workspaceSlug,
  projectId,
  completeId,
  completing,
  completeError,
  onStartComplete,
  onConfirmComplete,
  onCancelComplete,
}: RowProps): JSX.Element => {
  const {
    busy,
    error,
    archive,
    clearError,
    openArchive,
    cancelArchive,
    startSprint,
    returnToPlanned,
    archiveConfirmed,
  } = useSprintRowMutations(sprint, workspaceSlug, projectId)
  const { editing, moving, openEditor, closeEditor, closeMoving, toggleMoving } = useSprintRowPanels(clearError)
  const sprintIssues = useMemo(() => issues.filter((issue) => issue.sprint_id === sprint.id), [issues, sprint.id])
  const startCompletion = useCallback(() => {
    onStartComplete(sprint.id)
  }, [onStartComplete, sprint.id])
  const confirmCompletion = useCallback(() => {
    onConfirmComplete(sprint)
  }, [onConfirmComplete, sprint])
  const query = new URLSearchParams({ projectId, workspace: workspaceSlug, sprintId: sprint.id })
  return (
    <div className={CARD}>
      <div className='flex items-center gap-3 flex-wrap mb-[0.375rem]'>
        <span className='font-semibold text-base text-text-base'>{sprint.name}</span>
        <StatusBadge status={sprint.status} />
      </div>
      {isNonEmptyText(sprint.goal) && <p className='text-sm text-text-muted italic mb-2'>{sprint.goal}</p>}
      {renderSprintFacts(sprint, sprintIssues)}
      {editing ? (
        <SprintForm
          id={`edit-${sprint.id}`}
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          sprint={sprint}
          onClose={closeEditor}
          submitLabel='Save sprint'
        />
      ) : (
        <div className='flex gap-2 items-center flex-wrap'>
          <Button as='a' href={`/issues?${query}`} variant='outline' size='sm'>
            View issues →
          </Button>
          <Button variant='outline' size='sm' disabled={busy} onClick={openEditor}>
            Edit
          </Button>
          {renderSprintStatusActions({
            sprint,
            sprints,
            busy,
            completeId,
            completing,
            completeError,
            onStartComplete: startCompletion,
            onConfirmComplete: confirmCompletion,
            onCancelComplete,
            startSprint,
            returnToPlanned,
          })}
          <Button variant='outline' size='sm' disabled={busy} onClick={toggleMoving}>
            Move issues
          </Button>
          {renderSprintArchiveControl({ archive, busy, archiveConfirmed, cancelArchive, openArchive })}
        </div>
      )}
      {isNonEmptyText(error) && !editing && (
        <p role='alert' className='text-danger-text text-xs mt-2'>
          {error}
        </p>
      )}
      {moving && (
        <MoveIssuesForm
          sprint={sprint}
          sprints={sprints}
          issues={sprintIssues}
          projectId={projectId}
          workspaceSlug={workspaceSlug}
          onClose={closeMoving}
        />
      )}
    </div>
  )
}
