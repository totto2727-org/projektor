'use client'
import { Number, Predicate } from 'effect'
import { useCallback, useState } from 'react'
import type { JSX } from 'react'

import { formatTimestampDate } from '@/features/timestamp.ts'

import type { FeedbackSource, FeedbackVersionSummary } from './feedback-source-settings.tsx'
import { NewSourceModal } from './new-source-modal.tsx'

export interface SourceSummary {
  sourceId: string
  sourceName?: string | null
  totalCount: number
  versions: FeedbackVersionSummary[]
}

interface Props {
  workspaceSlug: string
  projectId: string
  initialSources: Readonly<FeedbackSource[]>
  initialSummaries: Readonly<SourceSummary[]>
}

const formatDate = function formatDate(ts: number): string {
  return formatTimestampDate(ts)
}

const statusLabel = function statusLabel(source: FeedbackSource): string {
  if (Predicate.isNotNullish(source.revokedAt)) {
    return 'Revoked'
  }
  return source.isActive ? 'Active' : 'Inactive'
}

const statusClass = function statusClass(source: FeedbackSource): string {
  if (Predicate.isNotNullish(source.revokedAt)) {
    return 'opacity-60'
  }
  return source.isActive ? '' : 'opacity-75'
}

const CARD_CLASS =
  'flex flex-col gap-2 p-4 bg-surface border border-border rounded-lg no-underline shadow-xs ' +
  'transition-all duration-150 hover:border-accent hover:-translate-y-px'
const NO_FEEDBACK_COUNT = 0
const UNOBSERVED_ACTIVITY_TIMESTAMP = 0

const SourceCard = ({
  source,
  summary,
  workspaceSlug,
  projectId,
}: {
  source: FeedbackSource
  summary?: SourceSummary
  workspaceSlug: string
  projectId: string
}): JSX.Element => {
  const total = summary?.totalCount
  const timestamps = summary?.versions.flatMap((version) => version.lastSeenAt) ?? []
  const lastSeenAt = Number.ReducerMax.combineAll(timestamps)
  const hasFeedback = Predicate.isNotNullish(total) && total !== NO_FEEDBACK_COUNT
  return (
    <a
      href={`/feedback/${encodeURIComponent(source.id)}?workspace=${encodeURIComponent(workspaceSlug)}&projectId=${encodeURIComponent(projectId)}`}
      className={`${CARD_CLASS} ${statusClass(source)}`}
    >
      <div className='flex items-center justify-between gap-2'>
        <span className='font-bold text-text-base'>{source.name}</span>
        <span className='text-[0.7rem] font-medium px-1.5 py-0.5 rounded bg-bg border border-border text-text-muted'>
          {statusLabel(source)}
        </span>
      </div>
      <span className='text-xs text-text-muted'>{hasFeedback ? `${total} total` : 'No feedback yet'}</span>
      <span className='text-xs text-text-muted'>
        {lastSeenAt > UNOBSERVED_ACTIVITY_TIMESTAMP ? `Last activity ${formatDate(lastSeenAt)}` : 'No activity yet'}
      </span>
    </a>
  )
}

const NewSourceCard = ({ onClick }: { onClick: () => void }): JSX.Element => (
  <button
    type='button'
    onClick={onClick}
    className={`${CARD_CLASS} items-center justify-center text-text-muted font-medium min-h-[104px] cursor-pointer`}
  >
    + New source
  </button>
)

export const FeedbackSourceGrid = ({
  workspaceSlug,
  projectId,
  initialSources,
  initialSummaries,
}: Props): JSX.Element => {
  const sources = initialSources
  const summaries = initialSummaries
  const [showCreate, setShowCreate] = useState(false)
  const openCreate = useCallback(() => setShowCreate(true), [])
  const closeCreate = useCallback(() => setShowCreate(false), [])

  const summaryBySource = new Map(summaries.map((summary) => [summary.sourceId, summary]))

  return (
    <section>
      <h1 className='text-xl font-bold text-text-base mb-4'>Feedback sources</h1>
      <div className='grid gap-4 grid-cols-[repeat(auto-fill,minmax(240px,1fr))]'>
        {sources.map((source) => (
          <SourceCard
            key={source.id}
            source={source}
            summary={summaryBySource.get(source.id)}
            workspaceSlug={workspaceSlug}
            projectId={projectId}
          />
        ))}
        <NewSourceCard onClick={openCreate} />
      </div>
      {showCreate && (
        <NewSourceModal
          projectId={projectId}
          workspaceSlug={workspaceSlug}
          onClose={closeCreate}
        />
      )}
    </section>
  )
}
