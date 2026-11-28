'use client'

import { Array, Predicate, String } from 'effect'
import { useCallback, useState } from 'react'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { Button } from '@/components/ui/button.tsx'
import { shareIssue } from '@/features/issues/actions.ts'
import { issueUrl } from '@/features/issues/utils/issue-url.ts'

import { issueStatusStyles } from './board-utils.ts'
import type { IssueData } from './issue-detail-helpers.ts'

export { AttachmentsSection } from './issue-attachments.tsx'
export { CommentsSection } from './issue-comments.tsx'
export { BodySection, TitleSection } from './issue-inline-editors.tsx'
export { RelationsSection } from './issue-relations.tsx'
export { SidebarPanel } from './issue-sidebar-fields.tsx'

const COPY_CONFIRMATION_MS = 2000
const EMPTY_ROLLUP_TOTAL = 0

const observeClipboardWrite = async (write: Promise<void>): Promise<void> => {
  try {
    await write
  } catch {
    // Clipboard permission failures leave the existing timed confirmation in place.
  }
}

export const RefChip = ({ issueRef, copyUrl }: { issueRef: string; copyUrl: string }): JSX.Element => {
  const [copiedRef, setCopiedRef] = useState(false)

  const copyLink = useCallback((): void => {
    void observeClipboardWrite(navigator.clipboard.writeText(new URL(copyUrl, globalThis.location.origin).href))
    setCopiedRef(true)
    setTimeout(() => {
      setCopiedRef(false)
    }, COPY_CONFIRMATION_MS)
  }, [copyUrl])

  return (
    <button
      type='button'
      onClick={copyLink}
      title={copiedRef ? 'Copied!' : 'Copy link'}
      className='font-mono text-xs font-semibold px-2 py-[0.2rem] rounded bg-surface border
				border-border text-text-muted inline-flex items-center gap-1.5 cursor-pointer
				hover:text-text-base transition-colors'
    >
      {issueRef}
      {copiedRef ? (
        <svg
          width='12'
          height='12'
          viewBox='0 0 24 24'
          fill='none'
          stroke='currentColor'
          strokeWidth='2.5'
          strokeLinecap='round'
          strokeLinejoin='round'
        >
          <title>Copied</title>
          <polyline points='20 6 9 17 4 12' />
        </svg>
      ) : (
        <svg
          width='12'
          height='12'
          viewBox='0 0 24 24'
          fill='none'
          stroke='currentColor'
          strokeWidth='2'
          strokeLinecap='round'
          strokeLinejoin='round'
        >
          <title>Copy</title>
          <rect x='9' y='9' width='13' height='13' rx='2' ry='2' />
          <path d='M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' />
        </svg>
      )}
    </button>
  )
}

export const ShareButton = ({ issueId, workspaceSlug }: { issueId: string; workspaceSlug?: string }): JSX.Element => {
  const [shareUrl, setShareUrl] = useState<string>()
  const [sharingLoading, setSharingLoading] = useState(false)
  const [copiedShare, setCopiedShare] = useState(false)

  const createShareLink = async function createShareLink(): Promise<void> {
    if (Predicate.isNotNullish(shareUrl) && String.isNonEmpty(shareUrl)) {
      setShareUrl(undefined)
      return
    }
    setSharingLoading(true)
    try {
      const data = unwrapResult(await shareIssue({ workspaceSlug, issueId }))
      setShareUrl(`${globalThis.location.origin}${data.url}`)
    } catch {
      // Non-fatal
    }
    setSharingLoading(false)
  }

  const copyShareUrl = useCallback((): void => {
    if (Predicate.isNullish(shareUrl) || String.isEmpty(shareUrl)) {
      return
    }
    void observeClipboardWrite(navigator.clipboard.writeText(shareUrl))
    setCopiedShare(true)
    setTimeout(() => {
      setCopiedShare(false)
    }, COPY_CONFIRMATION_MS)
  }, [shareUrl])

  const renderShareLinkControls = (): JSX.Element => (
    <div className='flex items-center gap-1'>
      <input
        type='text'
        readOnly
        value={shareUrl}
        className='flex-1 text-xs bg-surface border border-border rounded px-2 py-1 font-mono truncate'
      />
      <Button
        onClick={copyShareUrl}
        variant='outline'
        size='sm'
        // oxlint-disable-next-line react/forbid-component-props -- Keep the copy action visible beside a long share URL.
        className='shrink-0'
        title={copiedShare ? 'Copied!' : 'Copy'}
      >
        {copiedShare ? '✓' : 'Copy'}
      </Button>
    </div>
  )
  return (
    <div className='relative'>
      <Button
        onClick={asyncEventHandler(createShareLink)}
        disabled={sharingLoading}
        variant='outline'
        size='sm'
        title='Share issue'
      >
        {sharingLoading ? '…' : 'Share'}
      </Button>
      {isNonEmptyText(shareUrl) && (
        <div
          className='absolute left-0 top-full mt-1 z-50 bg-bg border border-border rounded-md
						shadow-elevation-sm p-3 w-72'
        >
          <p className='text-xs text-text-muted mb-2'>Share link · Expires in 3 days</p>
          {renderShareLinkControls()}
        </div>
      )}
    </div>
  )
}

export const ParentBadge = ({ parentEpic }: { parentEpic: IssueData | null }): false | JSX.Element => {
  if (!parentEpic) {
    return false
  }
  const isEpic = parentEpic.type_key === 'epic'
  const ref = isNonEmptyText(parentEpic.project_key)
    ? `${parentEpic.project_key}-${parentEpic.number}`
    : `#${parentEpic.number}`
  return (
    <a
      href={issueUrl(parentEpic, parentEpic.workspaceSlug)}
      className={`inline-flex items-center gap-1 px-2 py-[0.125rem] rounded no-underline text-xs font-medium border ${
        isEpic ? 'bg-epic-bg text-epic-text border-epic-border' : 'bg-surface text-text-muted border-border'
      }`}
    >
      <span>{isEpic ? '⬡' : '↑'}</span>
      <span>
        {parentEpic.type_name ?? 'Parent'}: {ref} {parentEpic.title}
      </span>
    </a>
  )
}

export const ChildIssuesSection = ({
  issue,
  childIssues,
}: {
  issue: IssueData
  childIssues: Readonly<IssueData[]>
}): false | JSX.Element => {
  if (issue.type_key !== 'epic') {
    return false
  }

  const renderChildIssueRows = (): JSX.Element => (
    <div className='flex flex-col gap-2'>
      {childIssues.map((child) => {
        const childRef = isNonEmptyText(child.project_key) ? `${child.project_key}-${child.number}` : `#${child.number}`
        return (
          <div
            key={child.id}
            className='flex items-center gap-[0.625rem] px-3 py-2 border border-border rounded-md bg-surface flex-wrap'
          >
            <span className='font-mono text-[0.8rem] text-text-muted shrink-0'>{childRef}</span>
            <a
              href={issueUrl(child, child.workspaceSlug)}
              className='text-text-base no-underline text-sm flex-1 min-w-0 truncate hover:underline'
            >
              {child.title}
            </a>
            {isNonEmptyText(child.status_category) && (
              <span
                className='px-2 py-[0.125rem] rounded text-xs font-medium border border-border shrink-0'
                style={issueStatusStyles(child.status_category).label}
              >
                {child.status_name ?? child.status_category.replace('_', ' ')}
              </span>
            )}
            {child.priority && child.priority !== 'none' && (
              <span
                className='px-2 py-[0.125rem] rounded text-xs font-medium shrink-0 capitalize'
                // oxlint-disable-next-line react-perf/jsx-no-new-object-as-prop -- Each child priority selects its own CSS variable pair from the current DTO.
                style={{
                  background: `var(--priority-${child.priority}-bg)`,
                  color: `var(--priority-${child.priority}-text)`,
                }}
              >
                {child.priority}
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
  return (
    <section className='mb-8'>
      <div className='flex items-center gap-3 mb-4'>
        <span className='text-[0.7rem] font-semibold uppercase tracking-wider text-text-muted whitespace-nowrap'>
          Child issues{Array.isReadonlyArrayNonEmpty(childIssues) && ` (${childIssues.length})`}
        </span>
        {issue.rollup && issue.rollup.total > EMPTY_ROLLUP_TOTAL && (
          <span className='text-xs text-text-muted whitespace-nowrap'>
            {issue.rollup.done} done · {issue.rollup.remaining} remaining
          </span>
        )}
        <div className='flex-1 h-px bg-border' />
      </div>
      {Array.isReadonlyArrayEmpty(childIssues) ? (
        <p className='text-text-muted italic'>No child issues yet.</p>
      ) : (
        renderChildIssueRows()
      )}
    </section>
  )
}
