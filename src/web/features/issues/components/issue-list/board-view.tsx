'use client'
import { String, Predicate, Array } from 'effect'
import { useCallback, useState } from 'react'
import type { DragEvent, JSX } from 'react'

import {
  BOARD_COLUMNS,
  readDraggedIssue,
  issueStatusStyles,
  getBoardColumnIssues,
  getFirstStatusForCategory,
  ISSUE_BOARD_WIDE_MIN_WIDTH,
} from '@/features/issues/components/board-utils.ts'
import type { Issue, TaskStatus } from '@/features/issues/components/board-utils.ts'

import { BoardCard } from './board-card.tsx'

const renderBoardColumnHeader = (col: (typeof BOARD_COLUMNS)[number], colIssues: Issue[]): JSX.Element => (
  <div className='px-3 py-2 bg-surface rounded-t-md border border-b-0 border-border flex justify-between items-center'>
    <span className='font-semibold text-sm' style={issueStatusStyles(col.category).label}>
      {col.label}
    </span>
    <span
      className={[
        'text-[0.7rem] text-text-muted bg-bg rounded-full px-[0.45rem] py-[0.1rem]',
        'font-semibold border border-border',
      ].join(' ')}
    >
      {colIssues.length}
    </span>
  </div>
)

const dropTarget = { border: '1px solid var(--accent)', background: 'var(--dropzone-bg)' }
const restingColumn = { border: '1px solid var(--border)', background: 'var(--bg)' }

export const BoardView = ({
  issues,
  statuses,
  changeStatus,
}: {
  issues: Issue[]
  statuses: TaskStatus[]
  changeStatus: (issueId: string, statusId: string) => void
}): JSX.Element => {
  const [dragIssueId, setDragIssueId] = useState<string>()
  const [dragOverColumn, setDragOverColumn] = useState<string>()

  const endCardDrag = useCallback((): void => {
    setDragIssueId(undefined)
  }, [])

  const leaveColumn = useCallback((event: DragEvent<HTMLElement>): void => {
    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
      setDragOverColumn(undefined)
    }
  }, [])

  const enterColumn = useCallback((event: DragEvent<HTMLElement>) => {
    event.preventDefault()
    setDragOverColumn(event.currentTarget.dataset.category)
  }, [])
  const dropIssue = useCallback(
    (event: DragEvent<HTMLElement>) => {
      event.preventDefault()
      const { dropStatusId } = event.currentTarget.dataset
      const issueId = readDraggedIssue(event.dataTransfer)
      if (
        issueId &&
        Predicate.isNotNullish(dropStatusId) &&
        String.isNonEmpty(dropStatusId) &&
        window.innerWidth >= ISSUE_BOARD_WIDE_MIN_WIDTH
      ) {
        changeStatus(issueId, dropStatusId)
      }
      setDragOverColumn(undefined)
    },
    [changeStatus],
  )
  const renderBoardColumnContent = (colIssues: Issue[], isOver: boolean): JSX.Element => (
    <div
      className={[
        'rounded-b-md min-h-24 max-h-[62vh] overflow-y-auto p-2 flex flex-col gap-2',
        'transition-[border-color,background] duration-100',
      ].join(' ')}
      style={isOver ? dropTarget : restingColumn}
    >
      {Array.isArrayEmpty(colIssues) ? (
        <p className='text-[0.8rem] text-text-muted text-center py-4 m-0'>No issues</p>
      ) : (
        colIssues.map((issue) => (
          <BoardCard
            key={issue.id}
            issue={issue}
            statuses={statuses}
            dragIssueId={dragIssueId}
            onDragStart={setDragIssueId}
            onDragEnd={endCardDrag}
            changeStatus={changeStatus}
          />
        ))
      )}
    </div>
  )

  return (
    <div className='flex gap-4 overflow-x-auto items-start max-sm:flex-col'>
      {BOARD_COLUMNS.map((col) => {
        const colIssues = getBoardColumnIssues(issues, col.category)
        const isOver = dragOverColumn === col.category
        const dropStatusId = getFirstStatusForCategory(statuses, col.category)?.id

        return (
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The entire named column, including its header and empty area, is a drop target.
          <section
            key={col.category}
            data-category={col.category}
            data-drop-status-id={dropStatusId}
            aria-label={`${col.label} column`}
            className='shrink-0 w-[270px] max-sm:w-full'
            onDragOver={enterColumn}
            onDragLeave={leaveColumn}
            onDrop={dropIssue}
          >
            {renderBoardColumnHeader(col, colIssues)}

            {renderBoardColumnContent(colIssues, isOver)}
          </section>
        )
      })}
    </div>
  )
}
