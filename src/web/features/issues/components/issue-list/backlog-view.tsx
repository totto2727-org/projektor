'use client'
import { Array } from 'effect'
import { useCallback, useMemo, useState } from 'react'
import type { DragEvent, JSX } from 'react'

import { readDraggedIssue, writeDraggedIssue, getBacklogIssues } from '@/features/issues/components/board-utils.ts'
import type { Issue } from '@/features/issues/components/board-utils.ts'

import { BacklogRow } from './backlog-row.tsx'
import { BacklogTableHead } from './backlog-table-head.tsx'
import { MobileCards } from './list-mobile-cards.tsx'
import type { IssueListTableProps } from './types-view.ts'

const REMOVE_NO_ISSUES = 0

const applyBacklogOrder = function applyBacklogOrder(
  issues: Readonly<Issue[]>,
  backlogOrder: string[],
): Readonly<Issue[]> {
  if (Array.isArrayEmpty(backlogOrder)) {
    return issues
  }
  const inOrder = backlogOrder.flatMap((id) => {
    const issue = issues.find((selectedIssue) => selectedIssue.id === id)
    return issue ? [issue] : []
  })
  const orderedIds = new Set(backlogOrder)
  const rest = issues.filter((issue) => !orderedIds.has(issue.id))
  return [...inOrder, ...rest]
}

export const BacklogView = ({
  issues,
  statuses,
  updatingId,
  updatingPriorityId,
  changeStatus,
  changePriority,
  sortBy,
  sortDir,
  onSort,
}: IssueListTableProps): JSX.Element => {
  const [backlogOrder, setBacklogOrder] = useState<string[]>([])
  const [backlogDragId, setBacklogDragId] = useState<string>()
  const [backlogDragOverId, setBacklogDragOverId] = useState<string>()

  const onBacklogDragStart = useCallback((selectedEvent: DragEvent<HTMLElement>, issueId: string): void => {
    writeDraggedIssue(selectedEvent.dataTransfer, issueId)
    setBacklogDragId(issueId)
  }, [])

  const onBacklogDragOver = useCallback((event: DragEvent<HTMLElement>, issueId: string): void => {
    event.preventDefault()
    setBacklogDragOverId(issueId)
  }, [])

  const onBacklogDragEnd = useCallback((): void => {
    setBacklogDragId(undefined)
    setBacklogDragOverId(undefined)
  }, [])

  const orderedIssues = useMemo(() => applyBacklogOrder(getBacklogIssues(issues), backlogOrder), [issues, backlogOrder])
  const onBacklogDrop = useCallback(
    (event: DragEvent<HTMLElement>, targetId: string): void => {
      event.preventDefault()
      const draggedId = readDraggedIssue(event.dataTransfer)
      if (!draggedId || draggedId === targetId) {
        onBacklogDragEnd()
        return
      }
      const ids = orderedIssues.map((issue) => issue.id)
      const without = ids.filter((id) => id !== draggedId)
      const targetIdx = without.indexOf(targetId)
      without.splice(targetIdx, REMOVE_NO_ISSUES, draggedId)
      setBacklogOrder(without)
      onBacklogDragEnd()
    },
    [onBacklogDragEnd, orderedIssues],
  )

  const leaveBacklog = useCallback((event: DragEvent<HTMLElement>) => {
    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
      setBacklogDragOverId(undefined)
    }
  }, [])
  if (Array.isReadonlyArrayEmpty(orderedIssues)) {
    return <p className='text-text-base'>No backlog issues match the current filters.</p>
  }
  const renderBacklogTable = (): JSX.Element => (
    <table className='w-full border-collapse text-[0.9rem]'>
      <BacklogTableHead sortBy={sortBy} sortDir={sortDir} onSort={onSort} />
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Clear the drag highlight only when leaving the entire row group. */}
      <tbody onDragLeave={leaveBacklog}>
        {orderedIssues.map((issue) => (
          <BacklogRow
            key={issue.id}
            issue={issue}
            statuses={statuses}
            updatingId={updatingId}
            updatingPriorityId={updatingPriorityId}
            changeStatus={changeStatus}
            changePriority={changePriority}
            isDragging={backlogDragId === issue.id}
            isOver={backlogDragOverId === issue.id && backlogDragId !== issue.id}
            onDragStart={onBacklogDragStart}
            onDragOver={onBacklogDragOver}
            onDrop={onBacklogDrop}
            onDragEnd={onBacklogDragEnd}
          />
        ))}
      </tbody>
    </table>
  )

  return (
    <>
      <div className='overflow-x-auto max-sm:hidden'>{renderBacklogTable()}</div>

      <MobileCards issues={orderedIssues} updatingPriorityId={updatingPriorityId} changePriority={changePriority} />
    </>
  )
}
