import { useCallback } from 'react'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { Button } from '@/components/ui/button.tsx'

import type { Feedback } from './feedback-list.tsx'

export const FeedbackRowActions = ({
  row,
  onMarkReviewed,
  onConvert,
}: {
  row: Feedback
  onMarkReviewed: (id: string) => void
  onConvert: (id: string) => void
}): JSX.Element => {
  const markReviewed = useCallback(() => {
    onMarkReviewed(row.id)
  }, [onMarkReviewed, row.id])
  const convert = useCallback(() => {
    onConvert(row.id)
  }, [onConvert, row.id])

  return (
    <div className='flex gap-2 flex-wrap'>
      {row.status === 'new' && (
        <Button type='button' variant='outline' size='sm' onClick={markReviewed}>
          Mark reviewed
        </Button>
      )}
      {isNonEmptyText(row.linkedIssueId) ? (
        <span className='text-[0.8rem] text-text-muted'>Linked</span>
      ) : (
        <Button type='button' variant='outline' size='sm' onClick={convert}>
          Convert to issue
        </Button>
      )}
    </div>
  )
}
