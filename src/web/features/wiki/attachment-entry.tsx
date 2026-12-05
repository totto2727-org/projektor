'use client'

import { Predicate, String } from 'effect'
import { useCallback } from 'react'
import type { JSX } from 'react'

import { Button } from '@/components/ui/button.tsx'
import { formatBytes } from '@/lib/file-size.ts'

export interface Attachment {
  id: string
  filename: string
  contentType: string
  size: number
  createdAt: number
}

const REFERENCED_STYLE = { background: 'var(--status-done-bg)', color: 'var(--status-done)' }

const UNREFERENCED_STYLE = { background: 'var(--priority-low-bg)', color: 'var(--priority-low-text)' }

const REFERENCED_BADGE_CLASS =
  'inline-flex items-center px-2 py-[0.1rem] rounded-full text-[0.72rem] font-semibold ' +
  'uppercase tracking-wide shrink-0'

export const AttachmentEntry = ({
  attachment,
  workspaceSlug,
  referenced,
  onDelete,
  isPublicViewer,
}: {
  attachment: Attachment
  workspaceSlug?: string
  referenced: boolean
  onDelete: (attachmentId: string) => void
  isPublicViewer: boolean
}): JSX.Element => {
  const deleteAttachment = useCallback((): void => {
    onDelete(attachment.id)
  }, [attachment.id, onDelete])
  const qs =
    Predicate.isNotNullish(workspaceSlug) && String.isNonEmpty(workspaceSlug) ? `?workspace=${workspaceSlug}` : ''
  return (
    <div className='flex items-center gap-3 px-3 py-2 border border-border rounded-md bg-surface'>
      <a
        href={`/api/files/${attachment.id}${qs}`}
        target='_blank'
        rel='noreferrer'
        className='text-accent text-sm no-underline hover:underline flex-1 min-w-0 truncate'
      >
        {attachment.filename}
      </a>
      <span className={REFERENCED_BADGE_CLASS} style={referenced ? REFERENCED_STYLE : UNREFERENCED_STYLE}>
        {referenced ? 'In page' : 'Unreferenced'}
      </span>
      <span className='text-xs text-text-muted shrink-0'>{formatBytes(attachment.size)}</span>
      {!isPublicViewer && (
        <Button
          size='sm'
          onClick={deleteAttachment}
          aria-label={`Delete ${attachment.filename}`}
          // oxlint-disable-next-line react/forbid-component-props -- Button forwards attachment-delete styling to the visible action.
          className='bg-transparent border-none text-text-muted px-[0.125rem] leading-none'
        >
          ×
        </Button>
      )}
    </div>
  )
}
