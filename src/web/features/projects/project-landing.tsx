'use client'

import { useForm } from '@tanstack/react-form'
import { Array, Schema, Predicate } from 'effect'
import { useActionState, useState } from 'react'
import type { JSX } from 'react'

import { nativeErrorMessageOr } from '#contracts/error-message.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { UpdateDescriptionInputSchema } from '#contracts/web-schemas/projects.ts'
import type { FlowMetrics, Project, RecentIssue, RecentWikiPage } from '#contracts/web-schemas/projects.ts'
import { unwrapResult } from '@/client/functions.ts'
import { useRuntime } from '@/client/runtime-context.ts'
import { FormErrors } from '@/components/form-errors.tsx'
import { Button } from '@/components/ui/button.tsx'
import { formatTimestampDate } from '@/features/timestamp.ts'

import { archiveProject, updateDescription } from './actions.ts'
import { ProjectFlowCharts } from './project-flow-charts.tsx'

const selectCanSubmit = (state: { canSubmit: boolean }): boolean => state.canSubmit

const colors: Record<string, string> = {
  cancelled: 'var(--status-cancelled)',
  done: 'var(--status-done)',
  in_progress: 'var(--status-in-progress)',
  in_review: 'var(--status-in-review)',
  todo: 'var(--status-todo)',
}
const heading = 'text-xs font-semibold text-text-muted m-0 mb-3 uppercase tracking-[0.05em]'
const badge = 'font-mono text-xs font-medium px-2 py-[0.125rem] rounded bg-surface border border-border text-text-muted'
const date = formatTimestampDate

interface ArchiveControls {
  archiveBusy: boolean
  requestError: string | undefined
  clearError: () => void
  toggleArchived: () => Promise<void>
}

const useProjectArchive = (project: Project, workspaceSlug: string): ArchiveControls => {
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [requestError, setRequestError] = useState<string>()
  const toggleArchived = async function toggleArchived(): Promise<void> {
    setArchiveBusy(true)
    setRequestError(undefined)
    const archived = !Predicate.isNotNullish(project.archivedAt)
    try {
      unwrapResult(await archiveProject({ workspaceSlug, projectId: project.id, archived }))
    } catch (error) {
      setArchiveBusy(false)
      setRequestError(`Save failed: ${nativeErrorMessageOr(error, () => 'Unknown error')}`)
      return
    }
    setArchiveBusy(false)
  }

  return {
    archiveBusy,
    requestError,
    clearError: () => {
      setRequestError(undefined)
    },
    toggleArchived,
  }
}

export const ProjectLanding = ({
  initialProject: project,
  initialIssues,
  initialWiki,
  initialFlow,
  workspaceSlug,
  canEdit,
}: {
  initialProject: Project
  initialIssues: Readonly<RecentIssue[]>
  initialWiki: Readonly<RecentWikiPage[]>
  initialFlow: FlowMetrics | null
  workspaceSlug: string
  canEdit: boolean
}): JSX.Element => {
  const runtime = useRuntime()
  const [result, formAction, pending] = useActionState(updateDescription, null)
  const canMutate = canEdit && runtime.scope?.user.email !== 'public-viewer@projektor.local'
  const effectiveSlug =
    runtime.scope?.selection.kind === 'project' ? runtime.scope.selection.workspace.slug : workspaceSlug
  const { archiveBusy, requestError, clearError, toggleArchived } = useProjectArchive(project, effectiveSlug)
  const form = useForm({
    defaultValues: {
      workspaceSlug: effectiveSlug,
      projectId: project.id,
      description: project.description ?? '',
    },
    validators: {
      onChange: Schema.toStandardSchemaV1(UpdateDescriptionInputSchema),
      onSubmit: Schema.toStandardSchemaV1(UpdateDescriptionInputSchema),
    },
  })

  const [editSession, setEditSession] = useState<{ initialResult: typeof result }>()
  const editing = Predicate.isNotNullish(editSession) && (result === editSession.initialResult || result?.ok !== true)

  const startEditing = function startEditing(): void {
    clearError()
    form.reset({
      workspaceSlug: effectiveSlug,
      projectId: project.id,
      description: project.description ?? '',
    })
    setEditSession({ initialResult: result })
  }

  const renderProjectBreadcrumb = (): JSX.Element => (
    <nav className='text-sm text-text-muted mb-2'>
      <a href={`/?workspace=${encodeURIComponent(effectiveSlug)}`} className='text-text-muted no-underline'>
        Projects
      </a>
      <span className='mx-[0.375rem]'>/</span>
      {project.name}
    </nav>
  )
  const renderProjectHeading = (): JSX.Element => (
    <div className='flex items-center gap-3 mb-2'>
      <h1 className='m-0 text-2xl font-bold text-text-base'>{project.name}</h1>
      <span className={badge}>{project.key}</span>
      {Predicate.isNotNullish(project.archivedAt) && <span className={badge}>Archived</span>}
      {canMutate && (
        <Button
          variant='outline'
          size='sm'
          onClick={() => {
            void toggleArchived()
          }}
          disabled={archiveBusy || pending}
        >
          {Predicate.isNotNullish(project.archivedAt) ? 'Unarchive' : 'Archive'}
        </Button>
      )}
    </div>
  )
  const renderProjectDescriptionInput = (): JSX.Element => {
    const { Field } = form
    return (
      <Field name='description'>
        {(field) => (
          <textarea
            name='description'
            value={field.state.value}
            rows={3}
            maxLength={500}
            aria-label='Project description'
            className='w-full px-3 py-2 border border-border rounded text-sm bg-bg text-text-base font-[inherit] leading-[1.5] resize-y'
            onBlur={field.handleBlur}
            onChange={(event) => {
              field.handleChange(event.currentTarget.value)
            }}
          />
        )}
      </Field>
    )
  }
  const renderProjectDescriptionActions = (canSubmit: boolean): JSX.Element => (
    <div className='flex gap-2 mt-2'>
      <Button type='submit' variant='primary' size='sm' disabled={pending || !canSubmit}>
        {pending ? 'Saving…' : 'Save'}
      </Button>
      <Button
        type='button'
        variant='outline'
        size='sm'
        onClick={() => {
          setEditSession(undefined)
          form.reset({
            workspaceSlug: effectiveSlug,
            projectId: project.id,
            description: project.description ?? '',
          })
        }}
        disabled={pending}
      >
        Cancel
      </Button>
    </div>
  )
  const renderProjectDescriptionEditor = (): JSX.Element => (
    <form
      action={formAction}
      onSubmit={(event) => {
        if (!form.state.canSubmit) {
          event.preventDefault()
        }
      }}
    >
      <input type='hidden' name='workspaceSlug' value={effectiveSlug} />
      <input type='hidden' name='projectId' value={project.id} />
      {renderProjectDescriptionInput()}
      <FormErrors errors={form.state.errors} className='my-1' />
      {result && !result.ok && (
        <p role='alert' className='text-danger-text text-[0.8rem] my-1'>
          {result.message}
        </p>
      )}
      {isNonEmptyText(requestError) && (
        <p role='alert' className='text-danger-text text-[0.8rem] my-1'>
          {requestError}
        </p>
      )}
      <form.Subscribe<boolean> selector={selectCanSubmit}>{renderProjectDescriptionActions}</form.Subscribe>
    </form>
  )
  const renderEditableProjectDescription = (): JSX.Element => (
    <button
      type='button'
      className='w-full text-left bg-transparent cursor-pointer px-2 py-[0.375rem] rounded border border-transparent hover:border-border hover:bg-surface'
      onClick={startEditing}
      title='Click to edit description'
      aria-label='Edit project description'
    >
      <span
        className={`block text-sm text-text-muted whitespace-pre-wrap${isNonEmptyText(project.description) ? '' : ' italic'}`}
      >
        {project.description ?? 'Add a project description…'}
      </span>
    </button>
  )
  const renderDescriptionContent = (): JSX.Element => {
    if (editing) {
      return renderProjectDescriptionEditor()
    }
    return canMutate ? (
      renderEditableProjectDescription()
    ) : (
      <p className='m-0 px-2 py-[0.375rem] text-sm text-text-muted whitespace-pre-wrap'>
        {project.description ?? 'No description.'}
      </p>
    )
  }
  const renderProjectDescription = (): JSX.Element => (
    <div className='max-w-[640px]'>
      {renderDescriptionContent()}
      {isNonEmptyText(requestError) && !editing && (
        <p role='alert' className='text-danger-text text-[0.8rem] my-1'>
          {requestError}
        </p>
      )}
    </div>
  )
  const renderRecentIssueRows = (): JSX.Element[] =>
    initialIssues.map((issue) => (
      <div key={issue.id} className='flex items-baseline gap-2 py-2 border-b border-border last:border-b-0'>
        <span className='font-mono text-xs text-text-muted shrink-0'>
          {isNonEmptyText(issue.project_key) ? `${issue.project_key}-${issue.number}` : `#${issue.number}`}
        </span>
        <span
          className='text-[0.8rem] font-medium shrink-0 min-w-[4rem]'
          style={{ color: colors[issue.status_category ?? ''] ?? 'var(--text-muted)' }}
        >
          {issue.status_name ?? issue.status_key ?? 'Unscheduled'}
        </span>
        <a
          href={`/issues/view?id=${encodeURIComponent(issue.id)}&projectId=${encodeURIComponent(project.id)}&workspace=${encodeURIComponent(effectiveSlug)}`}
          className='text-text-base no-underline text-sm flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap hover:underline'
        >
          {issue.title}
        </a>
        <span className='text-xs text-text-muted shrink-0'>{date(issue.updated_at)}</span>
      </div>
    ))
  const renderRecentWikiRows = (): JSX.Element[] =>
    initialWiki.map((page) => {
      const renderRecentWikiContent = (): JSX.Element => (
        <div className='flex justify-between items-baseline gap-2'>
          <a
            href={`/wiki/${encodeURIComponent(page.slug)}?projectId=${encodeURIComponent(project.id)}&workspace=${encodeURIComponent(effectiveSlug)}`}
            className='text-text-base no-underline text-sm hover:underline'
          >
            {page.title}
          </a>
          <span className='text-xs text-text-muted shrink-0'>{date(page.updated_at)}</span>
        </div>
      )
      return (
        <div key={page.id} className='py-2 border-b border-border last:border-b-0'>
          {renderRecentWikiContent()}
        </div>
      )
    })
  return (
    <div className='page-container'>
      <header className='mb-6'>
        {renderProjectBreadcrumb()}
        {renderProjectHeading()}
        {renderProjectDescription()}
      </header>
      <ProjectFlowCharts flow={initialFlow} />
      <section className='mb-8' aria-labelledby='recent-issues-heading'>
        <h2 id='recent-issues-heading' className={heading}>
          Recent Issues
        </h2>
        {Array.isReadonlyArrayEmpty(initialIssues) ? (
          <p className='text-text-muted text-sm py-2'>No issues yet.</p>
        ) : (
          <div>{renderRecentIssueRows()}</div>
        )}
      </section>
      <section className='mb-8' aria-labelledby='recent-wiki-heading'>
        <h2 id='recent-wiki-heading' className={heading}>
          Recent Wiki Pages
        </h2>
        {Array.isReadonlyArrayEmpty(initialWiki) ? (
          <p className='text-text-muted text-sm py-2'>No wiki pages yet.</p>
        ) : (
          <div>{renderRecentWikiRows()}</div>
        )}
      </section>
    </div>
  )
}
