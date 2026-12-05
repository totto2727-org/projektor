import { Array } from 'effect'
import type { JSX } from 'react'

import type { Feedback } from './feedback-list.tsx'
import { FeedbackTableRow } from './feedback-table-row.tsx'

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

export const FeedbackTable = (props: FeedbackTableProps): JSX.Element => {
  const { rows, selected, expanded, onToggleSelectAll, onToggleRow, onToggleExpanded, onMarkReviewed, onConvert } =
    props
  const header = renderTableHeader(Array.isArrayNonEmpty(rows) && selected.size === rows.length, onToggleSelectAll)
  const tableRows = rows.map((row) => (
    <FeedbackTableRow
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
