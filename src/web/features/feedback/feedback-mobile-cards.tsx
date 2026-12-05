import type { JSX } from 'react'

import type { Feedback } from './feedback-list.tsx'
import { FeedbackMobileCard } from './feedback-mobile-card.tsx'

interface FeedbackMobileCardsProps {
  rows: Feedback[]
  selected: Set<string>
  expanded: Set<string>
  onToggleRow: (id: string) => void
  onToggleExpanded: (id: string) => void
  onMarkReviewed: (id: string) => void
  onConvert: (id: string) => void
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
