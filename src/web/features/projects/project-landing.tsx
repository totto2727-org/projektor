'use client'

import { useForm } from '@tanstack/react-form'
import { Array, Schema, Predicate } from 'effect'
import { useCallback, useActionState, useState } from 'react'
import type { ChangeEvent, JSX, SubmitEvent } from 'react'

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

const statusStyles: Record<string, { color: string }> = {
  cancelled: { color: 'var(--status-cancelled)' },
  done: { color: 'var(--status-done)' },
  in_progress: { color: 'var(--status-in-progress)' },
  in_review: { color: 'var(--status-in-review)' },
  todo: { color: 'var(--status-todo)' },
}
const unknownStatusStyle = { color: 'var(--text-muted)' }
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
  const toggleArchived = useCallback(async (): Promise<void> => {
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
  }, [project.archivedAt, project.id, workspaceSlug])

  return {
    archiveBusy,
    requestError,
    clearError: () => {
      setRequestError(undefined)
    },
    toggleArchived,
  }
}

interface ProjectDescriptionProps {
  project: Project
  effectiveSlug: string
  canMutate: boolean
  requestError: string | undefined
  clearError: () => void
  result: Awaited<ReturnType<typeof updateDescription>> | undefined
  formAction: (data: FormData) => void
  pending: boolean
}

const renderEditableProjectDescription = function renderEditableProjectDescription(
  project: Project,
  startEditing: () => void,
): JSX.Element {
  return (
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
}

const renderProjectDescriptionActions = function renderProjectDescriptionActions(
  canSubmit: boolean,
  pending: boolean,
  cancelEditing: () => void,
): JSX.Element {
  return (
    <div className='flex gap-2 mt-2'>
      <Button type='submit' variant='primary' size='sm' disabled={pending || !canSubmit}>
        {pending ? 'Saving…' : 'Save'}
      </Button>
      <Button type='button' variant='outline' size='sm' onClick={cancelEditing} disabled={pending}>
        Cancel
      </Button>
    </div>
  )
}

const ProjectDescriptionTextarea = ({
  field,
}: {
  field: {
    state: { value: string }
    handleBlur: () => void
    handleChange: (value: string) => void
  }
}): JSX.Element => {
  const { handleChange } = field
  const changeDescription = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      handleChange(event.currentTarget.value)
    },
    [handleChange],
  )
  return (
    <textarea
      name='description'
      value={field.state.value}
      rows={3}
      maxLength={500}
      aria-label='Project description'
      className='w-full px-3 py-2 border border-border rounded text-sm bg-bg text-text-base font-[inherit] leading-[1.5] resize-y'
      onBlur={field.handleBlur}
      onChange={changeDescription}
    />
  )
}

const renderDescriptionErrors = (
  errors: unknown,
  result: ProjectDescriptionProps['result'],
  requestError: string | undefined,
): JSX.Element => (
  <>
    <FormErrors
      errors={errors}
      // oxlint-disable-next-line react/forbid-component-props -- Space project description validation messages within the edit form.
      className='my-1'
    />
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
  </>
)

const ProjectDescription = function ProjectDescription({
  project,
  effectiveSlug,
  canMutate,
  requestError,
  clearError,
  result,
  formAction,
  pending,
}: ProjectDescriptionProps): JSX.Element {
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

  const validateSubmit = useCallback(
    (event: SubmitEvent<HTMLFormElement>) => {
      if (!form.state.canSubmit) {
        event.preventDefault()
      }
    },
    [form],
  )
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

  const cancelEditing = function cancelEditing(): void {
    setEditSession(undefined)
    form.reset({ workspaceSlug: effectiveSlug, projectId: project.id, description: project.description ?? '' })
  }

  const renderProjectDescriptionInput = (): JSX.Element => {
    const { Field } = form
    return <Field name='description'>{(field) => <ProjectDescriptionTextarea field={field} />}</Field>
  }
  const renderProjectDescriptionEditor = (): JSX.Element => (
    <form action={formAction} onSubmit={validateSubmit}>
      <input type='hidden' name='workspaceSlug' value={effectiveSlug} />
      <input type='hidden' name='projectId' value={project.id} />
      {renderProjectDescriptionInput()}
      {renderDescriptionErrors(form.state.errors, result, requestError)}
      <form.Subscribe<boolean> selector={selectCanSubmit}>
        {(canSubmit) => renderProjectDescriptionActions(canSubmit, pending, cancelEditing)}
      </form.Subscribe>
    </form>
  )
  const renderDescriptionContent = (): JSX.Element => {
    if (editing) {
      return renderProjectDescriptionEditor()
    }
    return canMutate ? (
      renderEditableProjectDescription(project, startEditing)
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
  return renderProjectDescription()
}

const renderRecentIssueRows = function renderRecentIssueRows(
  initialIssues: Readonly<RecentIssue[]>,
  projectId: string,
  effectiveSlug: string,
): JSX.Element[] {
  return initialIssues.map((issue) => (
    <div key={issue.id} className='flex items-baseline gap-2 py-2 border-b border-border last:border-b-0'>
      <span className='font-mono text-xs text-text-muted shrink-0'>
        {isNonEmptyText(issue.project_key) ? `${issue.project_key}-${issue.number}` : `#${issue.number}`}
      </span>
      <span
        className='text-[0.8rem] font-medium shrink-0 min-w-[4rem]'
        style={statusStyles[issue.status_category ?? ''] ?? unknownStatusStyle}
      >
        {issue.status_name ?? issue.status_key ?? 'Unscheduled'}
      </span>
      <a
        href={`/issues/view?id=${encodeURIComponent(issue.id)}&projectId=${encodeURIComponent(projectId)}&workspace=${encodeURIComponent(effectiveSlug)}`}
        className='text-text-base no-underline text-sm flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap hover:underline'
      >
        {issue.title}
      </a>
      <span className='text-xs text-text-muted shrink-0'>{date(issue.updated_at)}</span>
    </div>
  ))
}

const renderRecentWikiRows = function renderRecentWikiRows(
  initialWiki: Readonly<RecentWikiPage[]>,
  projectId: string,
  effectiveSlug: string,
): JSX.Element[] {
  return initialWiki.map((page) => {
    const renderRecentWikiContent = (): JSX.Element => (
      <div className='flex justify-between items-baseline gap-2'>
        <a
          href={`/wiki/${encodeURIComponent(page.slug)}?projectId=${encodeURIComponent(projectId)}&workspace=${encodeURIComponent(effectiveSlug)}`}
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
  const [result, formAction, pending] = useActionState(updateDescription, undefined)
  const canMutate = canEdit && runtime.scope?.user.email !== 'public-viewer@projektor.local'
  const effectiveSlug =
    runtime.scope?.selection.kind === 'project' ? runtime.scope.selection.workspace.slug : workspaceSlug
  const { archiveBusy, requestError, clearError, toggleArchived } = useProjectArchive(project, effectiveSlug)
  const archive = useCallback(() => {
    void toggleArchived()
  }, [toggleArchived])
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
        <Button variant='outline' size='sm' onClick={archive} disabled={archiveBusy || pending}>
          {Predicate.isNotNullish(project.archivedAt) ? 'Unarchive' : 'Archive'}
        </Button>
      )}
    </div>
  )
  return (
    <div className='page-container'>
      <header className='mb-6'>
        {renderProjectBreadcrumb()}
        {renderProjectHeading()}
        {canMutate && (
          <p className='text-sm text-text-muted'>
            {Predicate.isNotNullish(project.archivedAt)
              ? 'Restoring returns this project and its content to shared views.'
              : 'Archiving hides this project from shared views. Its issues, wiki pages, and attachments are kept.'}
          </p>
        )}
        <ProjectDescription
          project={project}
          effectiveSlug={effectiveSlug}
          canMutate={canMutate}
          requestError={requestError}
          clearError={clearError}
          result={result}
          formAction={formAction}
          pending={pending}
        />
      </header>
      <ProjectFlowCharts flow={initialFlow} />
      <section className='mb-8' aria-labelledby='recent-issues-heading'>
        <h2 id='recent-issues-heading' className={heading}>
          Recent Issues
        </h2>
        {Array.isReadonlyArrayEmpty(initialIssues) ? (
          <p className='text-text-muted text-sm py-2'>No issues yet.</p>
        ) : (
          <div>{renderRecentIssueRows(initialIssues, project.id, effectiveSlug)}</div>
        )}
      </section>
      <section className='mb-8' aria-labelledby='recent-wiki-heading'>
        <h2 id='recent-wiki-heading' className={heading}>
          Recent Wiki Pages
        </h2>
        {Array.isReadonlyArrayEmpty(initialWiki) ? (
          <p className='text-text-muted text-sm py-2'>No wiki pages yet.</p>
        ) : (
          <div>{renderRecentWikiRows(initialWiki, project.id, effectiveSlug)}</div>
        )}
      </section>
    </div>
  )
}
