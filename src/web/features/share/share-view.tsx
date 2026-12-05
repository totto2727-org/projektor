'use client'

import { Array } from 'effect'
import { Fragment } from 'react'
import type { CSSProperties, JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { MarkdownPreview } from '@/components/markdown/markdown-preview.tsx'
import type { RenderedMarkdown } from '@/components/markdown/render.ts'
import { Badge } from '@/components/ui/badge.tsx'
import { formatLocalDate } from '@/features/timestamp.ts'

import type { WorkspaceBrandDto } from './brand.ts'

export interface SharedIssue {
  title: string
  body: string | null
  priority: string
  status_name: string | null
  status_category: string | null
  project_key: string | null
  project_name: string | null
  assignee_name: string | null
  created_at: number
  expires_at: number
  customFields: Readonly<{ key: string; label: string; type: string; value: string }[]>
  brand: WorkspaceBrandDto
}

const PRIORITY_LABELS: Record<string, string> = {
  high: 'High',
  low: 'Low',
  medium: 'Medium',
  none: 'No priority',
  urgent: 'Urgent',
}

const PRIORITY_COLORS: Record<string, CSSProperties> = {
  urgent: { background: 'var(--priority-urgent-bg)', color: 'var(--priority-urgent-text)' },
  high: { background: 'var(--priority-high-bg)', color: 'var(--priority-high-text)' },
  medium: { background: 'var(--priority-medium-bg)', color: 'var(--priority-medium-text)' },
  low: { background: 'var(--priority-low-bg)', color: 'var(--priority-low-text)' },
  none: { background: 'var(--priority-none-bg)', color: 'var(--priority-none-text)' },
}

export const ErrorState = ({ error }: { error: string }): JSX.Element => {
  const isExpired = error === 'not_found'
  return (
    <div className='p-8 text-center'>
      <p className='text-5xl mb-4'>{isExpired ? '🔗' : '⚠'}</p>
      <h2 className='mb-2'>{isExpired ? 'Link not found or expired' : 'Something went wrong'}</h2>
      <p className='text-text-muted'>
        {isExpired
          ? 'This share link may have expired (links are valid for 3 days) or the URL is incorrect.'
          : 'Unable to load the shared issue. Please try again later.'}
      </p>
      <a href='/' className='text-accent no-underline mt-6 inline-block'>
        ← Go to Projektor
      </a>
    </div>
  )
}

const IssueHeader = ({ issue }: { issue: SharedIssue }): JSX.Element => {
  const inheritedPriority = issue.priority in PRIORITY_COLORS && !Object.hasOwn(PRIORITY_COLORS, issue.priority)
  const priorityStyle = inheritedPriority ? undefined : (PRIORITY_COLORS[issue.priority] ?? PRIORITY_COLORS.none)
  return (
    <header className='mb-6'>
      <div className='flex items-center gap-2 mb-3 flex-wrap'>
        {/* Priority badge */}
        {/* oxlint-disable-next-line react/forbid-component-props -- Badge forwards the priority's per-issue colors to its visible slot. */}
        <Badge style={priorityStyle}>{PRIORITY_LABELS[issue.priority] ?? issue.priority}</Badge>
        {/* Status badge */}
        {isNonEmptyText(issue.status_name) && (
          // oxlint-disable-next-line react/forbid-component-props -- Badge forwards status styling to its visible slot.
          <Badge className='bg-surface text-text-muted border border-border'>{issue.status_name}</Badge>
        )}
        {/* Project */}
        {isNonEmptyText(issue.project_name) && (
          <span className='text-xs text-text-muted'>
            {issue.project_name}
            {isNonEmptyText(issue.project_key) ? ` (${issue.project_key})` : ''}
          </span>
        )}
      </div>
      <h1 className='m-0 text-[1.375rem] font-bold leading-[1.3]'>{issue.title}</h1>
      <div className='mt-2 text-[0.8rem] text-text-muted flex gap-4 flex-wrap'>
        {isNonEmptyText(issue.assignee_name) && <span>Assignee: {issue.assignee_name}</span>}
        <span>Created {formatLocalDate(issue.created_at)}</span>
      </div>
    </header>
  )
}

const renderSharedCustomField = (field: SharedIssue['customFields'][number]): JSX.Element => (
  <Fragment key={field.key}>
    <dt className='text-text-muted font-medium'>{field.label}</dt>
    <dd className='m-0'>{field.value}</dd>
  </Fragment>
)

const CustomFieldsSection = ({ fields }: { fields: SharedIssue['customFields'] }): undefined | JSX.Element => {
  if (Array.isReadonlyArrayEmpty(fields)) {
    return undefined
  }
  return (
    <div className='border-t border-border pt-4'>
      <p className='text-[0.7rem] font-semibold uppercase tracking-[0.06em] text-text-muted mb-3'>Fields</p>
      <dl className='grid grid-cols-[max-content_1fr] gap-[0.4rem_1rem] text-[0.8125rem]'>
        {fields.map((field) => renderSharedCustomField(field))}
      </dl>
    </div>
  )
}

export const ShareView = ({
  issue,
  renderedBody,
}: Readonly<{
  issue: SharedIssue
  renderedBody?: RenderedMarkdown
}>): JSX.Element => (
  <div className='p-8'>
    {/* Banner */}
    <div className='bg-surface border border-border rounded-md py-[0.625rem] px-4 mb-6 flex items-center justify-between flex-wrap gap-2 text-[0.8125rem] text-text-muted'>
      <span>Shared view · Expires {formatLocalDate(issue.expires_at)}</span>
      <a href='/' className='text-accent no-underline font-medium'>
        Sign in to collaborate →
      </a>
    </div>

    {/* Header */}
    <IssueHeader issue={issue} />

    {/* Body */}
    {isNonEmptyText(issue.body) ? (
      // oxlint-disable-next-line react/forbid-component-props -- MarkdownPreview applies this spacing to the rendered description.
      <MarkdownPreview content={issue.body} initial={renderedBody} className='mb-6' />
    ) : (
      <p className='text-text-muted italic mb-6'>No description.</p>
    )}

    {/* Custom fields */}
    <CustomFieldsSection fields={issue.customFields} />
  </div>
)
