import { Array } from 'effect'
import { useCallback } from 'react'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'

import { FeedbackContext } from './feedback-context.tsx'
import type { Feedback } from './feedback-list.tsx'
import { FeedbackRowActions } from './feedback-row-actions.tsx'
import { formatDate, ratingDisplay } from './feedback-row-display.ts'

const TD = 'px-3 py-2 border-b border-border align-top text-[0.875rem]'

const TH = 'text-left px-3 py-2 border-b-2 border-border font-semibold text-text-base whitespace-nowrap'

export interface FeedbackTableProps {
  rows: Feedback[]
  selected: Set<string>
  expanded: Set<string>
  onToggleSelectAll: () => void
  onToggleRow: (id: string) => void
  onToggleExpanded: (id: string) => void
  onMarkReviewed: (id: string) => void
  onConvert: (id: string) => void
}

const renderFeedbackHeadingRow = (allSelected: boolean, onToggleSelectAll: () => void): JSX.Element => (
  <tr>
    <th className={TH}>
      <input type='checkbox' aria-label='select all' checked={allSelected} onChange={onToggleSelectAll} />
    </th>
    <th className={TH}>Rating</th>
    <th className={TH}>Feedback</th>
    <th className={TH}>Status</th>
    <th className={TH}>Received</th>
    <th className={TH} scope='col'>
      Actions
    </th>
  </tr>
)

const renderTableHeader = function renderTableHeader(allSelected: boolean, onToggleSelectAll: () => void): JSX.Element {
  const headingRow = renderFeedbackHeadingRow(allSelected, onToggleSelectAll)
  return <thead>{headingRow}</thead>
}

const FeedbackRow = ({
  row,
  selected,
  expanded,
  onToggleRow,
  onToggleExpanded,
  onMarkReviewed,
  onConvert,
}: {
  row: Feedback
  selected: Set<string>
  expanded: Set<string>
  onToggleRow: (id: string) => void
  onToggleExpanded: (id: string) => void
  onMarkReviewed: (id: string) => void
  onConvert: (id: string) => void
}): JSX.Element => {
  const toggleRow = useCallback(() => {
    onToggleRow(row.id)
  }, [onToggleRow, row.id])
  const toggleExpanded = useCallback(() => {
    onToggleExpanded(row.id)
  }, [onToggleExpanded, row.id])

  return (
    <tr>
      <td className={TD}>
        <input
          type='checkbox'
          aria-label={`select row ${row.id}`}
          checked={selected.has(row.id)}
          onChange={toggleRow}
        />
      </td>
      <td className={TD}>{ratingDisplay(row.rating, row.ratingScale)}</td>
      <td className={`${TD} text-text-base`}>
        <div>{row.body ?? '—'}</div>
        {isNonEmptyText(row.submitterLabel) && (
          <div className='text-[0.75rem] text-text-muted mt-1'>{row.submitterLabel}</div>
        )}
        <FeedbackContext row={row} expanded={expanded.has(row.id)} onToggle={toggleExpanded} />
      </td>
      <td className={`${TD} text-text-muted`}>{row.status}</td>
      <td className={`${TD} text-text-muted`}>{formatDate(row.createdAt)}</td>
      <td className={`${TD} whitespace-nowrap`}>
        <FeedbackRowActions row={row} onMarkReviewed={onMarkReviewed} onConvert={onConvert} />
      </td>
    </tr>
  )
}

export const FeedbackTable = (props: FeedbackTableProps): JSX.Element => {
  const { rows, selected, expanded, onToggleSelectAll, onToggleRow, onToggleExpanded, onMarkReviewed, onConvert } =
    props
  const header = renderTableHeader(Array.isArrayNonEmpty(rows) && selected.size === rows.length, onToggleSelectAll)
  const tableRows = rows.map((row) => (
    <FeedbackRow
      key={row.id}
      row={row}
      selected={selected}
      expanded={expanded}
      onToggleRow={onToggleRow}
      onToggleExpanded={onToggleExpanded}
      onMarkReviewed={onMarkReviewed}
      onConvert={onConvert}
    />
  ))
  return (
    <div className='overflow-x-auto max-sm:hidden'>
      <table className='w-full border-collapse text-[0.9rem]'>
        {header}
        <tbody>{tableRows}</tbody>
      </table>
    </div>
  )
}
