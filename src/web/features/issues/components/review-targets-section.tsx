'use client'
import { String, Array, Predicate } from 'effect'
import { useCallback, useRef, useState } from 'react'
import type { ChangeEvent, JSX } from 'react'

import { firstNonEmptyText, isNonEmptyText } from '#contracts/non-empty-text.ts'
import type { ReviewStatus } from '#contracts/review-targets.ts'
import type { Attachment } from '#contracts/web-schemas/issues.ts'
import { functionErrorMessageOr, unwrapResult } from '@/client/functions.ts'
import { setAttachmentReviewStatus } from '@/features/issues/actions.ts'

const STATUS_OPTIONS = [
  { value: 'fixing', label: '修正中', color: 'text-text-muted bg-surface' },
  { value: 'in_review', label: 'レビュー中', color: 'text-accent bg-surface' },
  { value: 'changes_requested', label: '要修正', color: 'text-text-muted bg-surface' },
  { value: 'done', label: '完了', color: 'text-text-base bg-success-bg' },
] satisfies { value: ReviewStatus; label: string; color: string }[]
const STATUS_OPTION_ELEMENTS = STATUS_OPTIONS.map((entry) => (
  <option key={entry.value} value={entry.value}>
    {entry.label}
  </option>
))

interface ReviewTargetDisplay {
  href: Attachment['url']
  name: string
  status: Attachment['reviewStatus']
  option: (typeof STATUS_OPTIONS)[number] | undefined
}

const getReviewTargetDisplay = (attachment: Attachment, workspaceSlug: string): ReviewTargetDisplay => {
  const status = attachment.reviewStatus
  const name = firstNonEmptyText(attachment.filename, attachment.url) ?? 'Attachment'
  const option = STATUS_OPTIONS.find((entry) => entry.value === status)
  const href =
    attachment.kind === 'file'
      ? `/api/files/${encodeURIComponent(attachment.id)}?${new URLSearchParams({ workspace: workspaceSlug })}`
      : attachment.url
  return { href, name, option, status }
}

const renderReviewTargetName = (display: ReviewTargetDisplay): JSX.Element =>
  Predicate.isNotNullish(display.href) && String.isNonEmpty(display.href) && Predicate.isNotNullish(display.status) ? (
    <a
      href={display.href}
      target='_blank'
      rel='noreferrer'
      className='text-accent underline break-words flex-1 min-w-0 order-first basis-full sm:order-none sm:basis-auto'
    >
      {display.name}
    </a>
  ) : (
    <span className='break-words flex-1 min-w-0 order-first basis-full sm:order-none sm:basis-auto'>
      {display.name}
    </span>
  )

const renderReviewStatusLabel = (selectedStatus: (typeof STATUS_OPTIONS)[number]): JSX.Element => (
  <>
    <span className={`rounded px-2 py-1 text-sm font-medium ${selectedStatus.color}`}>{selectedStatus.label}</span>
    {selectedStatus.value !== 'in_review' && <span className='text-xs text-text-muted'>レビュー不要</span>}
  </>
)

const renderReviewTargetFeedback = (
  pending: { attachment: Attachment; saved: boolean } | undefined,
  error: string | undefined,
): JSX.Element => (
  <>
    {pending && <output className='block mt-2 text-sm text-text-muted'>更新中…</output>}
    {isNonEmptyText(error) && (
      <p role='alert' className='mt-2 text-sm text-danger-text'>
        {error}
      </p>
    )}
  </>
)

interface ReviewTargetRowProps {
  attachment: Attachment
  workspaceSlug: string
  issueId: string
}

const useReviewStatus = ({
  attachment,
  workspaceSlug,
  issueId,
}: ReviewTargetRowProps): {
  pending: { attachment: Attachment; saved: boolean } | undefined
  error: string | undefined
  changeStatus: (nextStatus: ReviewStatus | null) => Promise<void>
} => {
  const [pending, setPending] = useState<{ attachment: Attachment; saved: boolean }>()
  const [error, setError] = useState<string>()
  const busy = useRef(false)
  if (pending?.saved === true && pending.attachment !== attachment) {
    setPending(undefined)
  }

  const isPending = Predicate.isNotNullish(pending)
  const changeStatus = useCallback(
    async (nextStatus: ReviewStatus | null): Promise<void> => {
      if (busy.current || isPending) {
        return
      }
      busy.current = true
      setPending({ attachment, saved: false })
      setError(undefined)
      try {
        unwrapResult(
          await setAttachmentReviewStatus({ workspaceSlug, issueId, attachmentId: attachment.id, status: nextStatus }),
        )
        /*
         * A refreshed attachment acknowledges invalidation, even if another writer
         * has already superseded this status or reverted it to the original value.
         * Never unlock during the write, or copy the submitted status into the UI.
         */
        setPending({ attachment, saved: true })
      } catch (currentError) {
        setError(
          functionErrorMessageOr(
            currentError,
            () => 'レビューステータスを更新できませんでした。もう一度お試しください。',
          ),
        )
        setPending(undefined)
      }
      busy.current = false
    },
    [isPending, attachment, workspaceSlug, issueId],
  )

  return { pending, error, changeStatus }
}

const ReviewTargetRow = (props: ReviewTargetRowProps): JSX.Element => {
  const { attachment, workspaceSlug } = props
  const { pending, error, changeStatus } = useReviewStatus(props)
  const display = getReviewTargetDisplay(attachment, workspaceSlug)
  const { name, option, status } = display

  const toggleReview = useCallback(
    (event: ChangeEvent<HTMLInputElement>): void => {
      // oxlint-disable-next-line unicorn/no-null -- Unchecking clears the attachment review status in the command payload.
      void changeStatus(event.currentTarget.checked ? 'fixing' : null)
    },
    [changeStatus],
  )
  const selectStatus = useCallback(
    (event: ChangeEvent<HTMLSelectElement>): void => {
      const selected = STATUS_OPTIONS.find((entry) => entry.value === event.currentTarget.value)
      if (selected) {
        void changeStatus(selected.value)
      }
    },
    [changeStatus],
  )
  const renderReviewTargetToggle = (): JSX.Element => (
    <label className='flex items-center gap-2 min-h-[44px]'>
      <input
        type='checkbox'
        checked={Predicate.isNotNullish(status)}
        disabled={Predicate.isNotNullish(pending)}
        aria-label={`${name}をレビュー対象にする`}
        onChange={toggleReview}
        className='size-4 accent-accent'
      />
      <span className='text-sm'>対象</span>
    </label>
  )

  const renderReviewStatusControls = (selectedStatus: (typeof STATUS_OPTIONS)[number]): JSX.Element => (
    <>
      {renderReviewStatusLabel(selectedStatus)}
      <select
        aria-label={`${name}のレビューステータス`}
        value={status ?? ''}
        disabled={Predicate.isNotNullish(pending)}
        onChange={selectStatus}
        className='min-h-[44px] max-w-full rounded border border-border bg-bg px-2 text-sm text-text-base'
      >
        {STATUS_OPTION_ELEMENTS}
      </select>
    </>
  )

  return (
    <li
      className={`border rounded-md p-3 min-w-0 ${status === 'in_review' ? 'border-accent bg-accent/10' : 'border-border bg-surface text-text-muted'}`}
      aria-busy={Predicate.isNotNullish(pending)}
    >
      <div className='flex flex-wrap items-center gap-3'>
        {renderReviewTargetToggle()}
        {renderReviewTargetName(display)}
        {option ? renderReviewStatusControls(option) : <span className='text-sm text-text-muted'>対象外</span>}
      </div>
      {renderReviewTargetFeedback(pending, error)}
    </li>
  )
}

export const ReviewTargetsSection = ({
  attachments,
  workspaceSlug,
  issueId,
  issueHref,
  focused = false,
}: {
  attachments: Readonly<Attachment[]>
  workspaceSlug: string
  issueId: string
  issueHref: string
  focused?: boolean
}): JSX.Element => {
  const eligible = attachments.filter((attachment) => attachment.kind === 'file' || attachment.kind === 'url')
  const selected = eligible
    .filter((attachment) => Predicate.isNotNullish(attachment.reviewStatus) && attachment.reviewStatus !== 'done')
    .toSorted((left, right) => {
      const priority = Number(right.reviewStatus === 'in_review') - Number(left.reviewStatus === 'in_review')
      return priority || left.createdAt - right.createdAt || left.id.localeCompare(right.id, 'en')
    })
  const available = eligible.filter((attachment) => Predicate.isNullish(attachment.reviewStatus))
  const inReview = selected.filter((attachment) => attachment.reviewStatus === 'in_review').length
  const reviewUrl = new URL(issueHref, 'https://frontend.invalid')
  reviewUrl.searchParams.set('tab', 'review-targets')
  const reviewHref = `${reviewUrl.pathname}${reviewUrl.search}${reviewUrl.hash}`
  const rows = (items: Readonly<Attachment[]>, label: string): JSX.Element => (
    <ul aria-label={label} className='list-none p-0 m-0 flex flex-col gap-2'>
      {items.map((attachment) => (
        <ReviewTargetRow key={attachment.id} attachment={attachment} workspaceSlug={workspaceSlug} issueId={issueId} />
      ))}
    </ul>
  )

  return (
    <section className='mb-8 min-w-0' aria-label='レビュー対象'>
      <div className='flex flex-wrap items-center justify-between gap-3 mb-3'>
        <h2 className='text-base font-semibold m-0'>レビュー対象 ({selected.length})</h2>
        <a
          href={focused ? issueHref : reviewHref}
          className='text-sm text-accent underline min-h-[44px] inline-flex items-center'
        >
          {focused ? '課題全体に戻る' : 'レビュー対象に集中'}
        </a>
      </div>
      <p className='text-sm text-text-muted mb-3'>
        添付ファイルとURLから、必要な対象だけを選択してください。選択すると「修正中」から始まります。
      </p>
      <p
        className={`text-sm rounded border border-border p-3 mb-3 ${inReview ? 'text-accent bg-surface' : 'text-text-base bg-success-bg'}`}
      >
        {inReview ? `レビュー待ち: ${inReview}件` : '現在レビューが必要な対象はありません'}
      </p>
      {selected.length ? (
        rows(selected, '選択済みのレビュー対象')
      ) : (
        <p className='text-sm text-text-muted mb-3'>表示するレビュー対象はありません。</p>
      )}
      {Array.isArrayNonEmpty(available) && (
        <details className='mt-4' open={!focused}>
          <summary className='cursor-pointer min-h-[44px] text-sm font-medium'>
            レビュー対象を選択 ({available.length})
          </summary>
          {rows(available, '選択できる添付ファイルとURL')}
        </details>
      )}
      {Array.isArrayEmpty(eligible) && (
        <p className='text-sm text-text-muted'>対象にできる添付ファイルまたはURLがありません。</p>
      )}
      <noscript>
        <p className='text-sm text-text-muted mt-3'>
          対象とステータスの変更にはJavaScriptが必要です。リンクから対象を開けます。
        </p>
      </noscript>
    </section>
  )
}
