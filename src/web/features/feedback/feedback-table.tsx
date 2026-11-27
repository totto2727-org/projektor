import { Array } from 'effect'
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

const renderFeedbackRow = (
  row: Feedback,
  { selected, expanded, onToggleRow, onToggleExpanded, onMarkReviewed, onConvert }: FeedbackTableProps,
): JSX.Element => (
  <tr key={row.id}>
    <td className={TD}>
      <input
        type='checkbox'
        aria-label={`select row ${row.id}`}
        checked={selected.has(row.id)}
        onChange={() => {
          onToggleRow(row.id)
        }}
      />
    </td>
    <td className={TD}>{ratingDisplay(row.rating, row.ratingScale)}</td>
    <td className={`${TD} text-text-base`}>
      <div>{row.body ?? '—'}</div>
      {isNonEmptyText(row.submitterLabel) && (
        <div className='text-[0.75rem] text-text-muted mt-1'>{row.submitterLabel}</div>
      )}
      <FeedbackContext
        row={row}
        expanded={expanded.has(row.id)}
        onToggle={() => {
          onToggleExpanded(row.id)
        }}
      />
    </td>
    <td className={`${TD} text-text-muted`}>{row.status}</td>
    <td className={`${TD} text-text-muted`}>{formatDate(row.createdAt)}</td>
    <td className={`${TD} whitespace-nowrap`}>
      <FeedbackRowActions row={row} onMarkReviewed={onMarkReviewed} onConvert={onConvert} />
    </td>
  </tr>
)

export const FeedbackTable = (props: FeedbackTableProps): JSX.Element => {
  const { rows, selected, onToggleSelectAll } = props
  const header = renderTableHeader(Array.isArrayNonEmpty(rows) && selected.size === rows.length, onToggleSelectAll)
  const tableRows = rows.map((row) => renderFeedbackRow(row, props))
  return (
    <div className='overflow-x-auto max-sm:hidden'>
      <table className='w-full border-collapse text-[0.9rem]'>
        {header}
        <tbody>{tableRows}</tbody>
      </table>
    </div>
  )
}
