import type { JSX } from 'react'
import { useCallback } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'

import { FeedbackContext } from './feedback-context.tsx'
import type { Feedback } from './feedback-list.tsx'
import { FeedbackRowActions } from './feedback-row-actions.tsx'
import { formatDate, ratingDisplay } from './feedback-row-display.ts'

interface FeedbackMobileCardsProps {
  rows: Feedback[]
  selected: Set<string>
  expanded: Set<string>
  onToggleRow: (id: string) => void
  onToggleExpanded: (id: string) => void
  onMarkReviewed: (id: string) => void
  onConvert: (id: string) => void
}

const renderMobileFeedbackSummary = (selector: JSX.Element, details: JSX.Element): JSX.Element => (
  <div className='flex items-start gap-2 mb-2'>
    {selector}
    {details}
  </div>
)

const renderMobileFeedbackDetails = (row: Feedback, expanded: boolean, onToggle: () => void): JSX.Element => (
  <div className='flex-1'>
    <div className='flex justify-between items-center gap-2 mb-1'>
      <span className='text-[0.9rem]'>{ratingDisplay(row.rating, row.ratingScale)}</span>
      <span className='text-[0.75rem] text-text-muted'>{formatDate(row.createdAt)}</span>
    </div>
    <div className='text-[0.875rem] text-text-base'>{row.body ?? '—'}</div>
    {isNonEmptyText(row.submitterLabel) && (
      <div className='text-[0.75rem] text-text-muted mt-1'>{row.submitterLabel}</div>
    )}
    <FeedbackContext row={row} expanded={expanded} onToggle={onToggle} />
    <div className='text-[0.75rem] text-text-muted mt-1'>{row.status}</div>
  </div>
)

const FeedbackMobileCard = ({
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

  const selector = (
    <input
      type='checkbox'
      aria-label={`select row ${row.id}`}
      checked={selected.has(row.id)}
      onChange={toggleRow}
      className='mt-1'
    />
  )
  const details = renderMobileFeedbackDetails(row, expanded.has(row.id), toggleExpanded)

  return (
    <div className='py-3 px-4 border border-border rounded-md bg-surface'>
      {renderMobileFeedbackSummary(selector, details)}
      <FeedbackRowActions row={row} onMarkReviewed={onMarkReviewed} onConvert={onConvert} />
    </div>
  )
}

export const FeedbackMobileCards = ({
  rows,
  selected,
  expanded,
  onToggleRow,
  onToggleExpanded,
  onMarkReviewed,
  onConvert,
}: FeedbackMobileCardsProps): JSX.Element => {
  const cards = rows.map((row) => (
    <FeedbackMobileCard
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
  return <div className='hidden max-sm:flex max-sm:flex-col max-sm:gap-3'>{cards}</div>
}
