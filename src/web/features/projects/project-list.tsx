'use client'

import { useForm } from '@tanstack/react-form'
import { Array, Predicate, Schema, String } from 'effect'
import { useCallback, useActionState, useEffect, useId, useRef } from 'react'
import type { ChangeEvent, JSX, SubmitEvent } from 'react'

import { hasMultipleItems, hasSingleItem } from '#contracts/item-count.ts'
import { CreateProjectInputSchema } from '#contracts/web-schemas/projects.ts'
import type { ProjectSummary } from '#contracts/web-schemas/projects.ts'
import type { RuntimeContext } from '@/client/runtime-context.ts'
import { useRuntime } from '@/client/runtime-context.ts'
import { FormErrors } from '@/components/form-errors.tsx'
import { Input } from '@/components/generated/input.tsx'
import { Button } from '@/components/ui/button.tsx'
import { EmptyState } from '@/components/ui/empty-state.tsx'

import { createProject } from './actions.ts'
import { ProjectTile } from './project-tile.tsx'

const selectCanSubmit = (state: { canSubmit: boolean }): boolean => state.canSubmit

interface Membership {
  id: string
  name: string
  slug: string
  role: 'owner' | 'admin' | 'member' | 'viewer'
}
const submitArchivedFilter = (event: ChangeEvent<HTMLInputElement>): void => {
  event.currentTarget.form?.requestSubmit()
}

const MAX_PROJECT_KEY_LENGTH = 10

const deriveKey = (name: string): string =>
  String.takeLeft(name.toUpperCase().replaceAll(/[^A-Z0-9]/gu, ''), MAX_PROJECT_KEY_LENGTH)

interface ProjectCreationField {
  handleBlur: () => void
  handleChange: (value: string) => void
  state: { value: string }
}

const renderArchivedCatalogFilter = (url: URL, showArchived: boolean): JSX.Element => {
  const renderArchiveOption = (): JSX.Element => (
    <label className='flex items-center gap-1.5 text-xs text-text-muted'>
      <input
        type='checkbox'
        name='includeArchived'
        value='true'
        defaultChecked={showArchived}
        onChange={submitArchivedFilter}
      />
      Show archived
    </label>
  )
  return (
    <form method='get' action={url.pathname} className='flex items-center gap-2'>
      {[...url.searchParams]
        .filter(([name]) => name !== 'includeArchived')
        .map(([name, value]) => (
          <input key={`${name}:${value}`} type='hidden' name={name} value={value} />
        ))}
      {renderArchiveOption()}
      <Button type='submit' variant='outline' size='sm'>
        Apply
      </Button>
    </form>
  )
}

const catalogAccess = (
  scope: RuntimeContext['scope'],
  projects: Readonly<ProjectSummary[]>,
  memberships: Readonly<Membership[]>,
): { accessPending: boolean; isPublicViewer: boolean; writable: Membership[] } => {
  const isPublicViewer = scope?.user.email === 'public-viewer@projektor.local'
  const selectedWorkspace = scope?.selection.kind === 'workspace' ? scope.selection.workspace : undefined
  const accessPending =
    Predicate.isNotNullish(selectedWorkspace) &&
    (selectedWorkspace.role === 'member' || selectedWorkspace.role === 'viewer') &&
    !projects.some((project) => project.workspace_slug === selectedWorkspace.slug)
  const writable = isPublicViewer
    ? []
    : memberships.filter(
        (item) =>
          (item.role === 'owner' || item.role === 'admin') &&
          (!selectedWorkspace || item.slug === selectedWorkspace.slug),
      )
  return { accessPending, isPublicViewer, writable }
}

const WorkspaceChoice = ({
  field,
  writable,
  pending,
}: {
  field: ProjectCreationField
  writable: Membership[]
  pending: boolean
}): JSX.Element => {
  const { handleChange } = field
  const changeWorkspace = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      handleChange(event.currentTarget.value)
    },
    [handleChange],
  )
  return hasMultipleItems(writable) ? (
    <select
      // Native selects otherwise size to their longest option, overflowing narrow forms.
      className='w-full min-w-0'
      name='workspaceSlug'
      required
      aria-label='Workspace'
      value={field.state.value}
      onChange={changeWorkspace}
      onBlur={field.handleBlur}
      disabled={pending}
    >
      <option value=''>Choose a workspace</option>
      {writable.map((item) => (
        <option key={item.id} value={item.slug}>
          {item.name} ({item.slug})
        </option>
      ))}
    </select>
  ) : (
    <>
      <input type='hidden' name='workspaceSlug' value={field.state.value} />
      <p className='m-0 text-sm text-text-muted'>
        {writable[0].name} ({writable[0].slug})
      </p>
    </>
  )
}
const ProjectKeyInput = ({ field, formId }: { field: ProjectCreationField; formId: string }): JSX.Element => {
  const { handleChange } = field
  const changeKey = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      handleChange(event.currentTarget.value.toUpperCase())
    },
    [handleChange],
  )
  return (
    <label htmlFor={`${formId}-key`} className='grid min-w-0 gap-1'>
      Key
      <Input
        id={`${formId}-key`}
        name='key'
        required
        maxLength={MAX_PROJECT_KEY_LENGTH}
        placeholder='MYPROJ'
        value={field.state.value}
        onBlur={field.handleBlur}
        onChange={changeKey}
      />
    </label>
  )
}
const ProjectDescriptionInput = ({ field, formId }: { field: ProjectCreationField; formId: string }): JSX.Element => {
  const { handleChange } = field
  const changeDescription = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      handleChange(event.currentTarget.value)
    },
    [handleChange],
  )
  return (
    <label htmlFor={`${formId}-description`} className='grid min-w-0 gap-1'>
      Description
      <Input
        id={`${formId}-description`}
        name='description'
        maxLength={500}
        placeholder='Optional description'
        value={field.state.value}
        onBlur={field.handleBlur}
        onChange={changeDescription}
      />
    </label>
  )
}
const ProjectNameInput = ({
  field,
  formId,
  deriveUntouchedKey,
}: {
  field: ProjectCreationField
  formId: string
  deriveUntouchedKey: (value: string) => void
}): JSX.Element => {
  const { handleChange } = field
  const changeName = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const { value } = event.currentTarget
      handleChange(value)
      deriveUntouchedKey(value)
    },
    [handleChange, deriveUntouchedKey],
  )
  return (
    <label htmlFor={`${formId}-name`} className='grid min-w-0 gap-1'>
      Name
      <Input
        id={`${formId}-name`}
        name='name'
        required
        maxLength={100}
        placeholder='My Project'
        value={field.state.value}
        onBlur={field.handleBlur}
        onChange={changeName}
      />
    </label>
  )
}

const renderProjectAccessPending = function renderProjectAccessPending(): JSX.Element {
  return (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Keep the navigable heading and its explanation together in the live region.
    <div role='status' className='flex flex-col items-center gap-3 text-center max-w-md mx-auto py-16 px-6'>
      <div
        aria-hidden='true'
        className='flex items-center justify-center w-12 h-12 rounded-full bg-surface border border-border text-2xl'
      >
        🔒
      </div>
      <h2 className='m-0 text-lg font-semibold text-text-base'>Access pending</h2>
      <p className='m-0 text-sm text-text-muted'>
        You’re not a member of any project group yet. Once a workspace admin adds you to a group, the projects, issues,
        and wiki pages you can access will appear here.
      </p>
    </div>
  )
}

const renderCreateProjectActions = function renderCreateProjectActions(
  canSubmit: boolean,
  pending: boolean,
  close: () => void,
): JSX.Element {
  return (
    <div className='flex gap-2 justify-end'>
      <Button type='button' variant='outline' size='sm' onClick={close} disabled={pending}>
        Cancel
      </Button>
      <Button type='submit' variant='primary' size='sm' disabled={pending || !canSubmit}>
        {pending ? 'Creating…' : 'Create project'}
      </Button>
    </div>
  )
}

interface ProjectListProps {
  initialProjects: Readonly<ProjectSummary[]>
  memberships: Readonly<Membership[]>
  showArchived?: boolean
}

const renderProjectCatalog = function renderProjectCatalog(initialProjects: Readonly<ProjectSummary[]>): JSX.Element {
  return Array.isReadonlyArrayEmpty(initialProjects) ? (
    <EmptyState title='No projects yet.' />
  ) : (
    <div className='grid gap-4 grid-cols-[repeat(auto-fill,minmax(280px,1fr))]'>
      {initialProjects.map((project) => (
        <ProjectTile key={project.id} project={project} />
      ))}
    </div>
  )
}

const renderCatalogControls = (
  url: URL,
  { showArchived, isPublicViewer, canCreate }: { showArchived: boolean; isPublicViewer: boolean; canCreate: boolean },
): JSX.Element => (
  <div className='flex justify-between items-center mb-4'>
    {renderArchivedCatalogFilter(url, showArchived)}
    {isPublicViewer ? (
      <p className='text-xs text-text-muted m-0'>Read-only demo — projects can&apos;t be created here.</p>
    ) : (
      !canCreate && (
        <p className='text-xs text-text-muted m-0'>You need an owner or admin workspace role to create projects.</p>
      )
    )}
  </div>
)

const renderCreationErrors = (
  errors: unknown,
  result: Awaited<ReturnType<typeof createProject>> | undefined,
): JSX.Element => (
  <>
    <FormErrors
      errors={errors}
      // oxlint-disable-next-line react/forbid-component-props -- Align project creation validation with the adjacent failure message.
      className='m-0 text-red-600'
    />
    {result && !result.ok && (
      <p role='alert' className='m-0 text-xs text-red-600'>
        {result.message}
      </p>
    )}
  </>
)

export const ProjectList = ({ initialProjects, memberships, showArchived = false }: ProjectListProps): JSX.Element => {
  const formId = useId()
  const runtime = useRuntime()
  const url = new URL(runtime.url)
  const disclosure = useRef<HTMLDetailsElement>(null)
  const [result, formAction, pending] = useActionState(createProject, undefined)
  const { accessPending, isPublicViewer, writable } = catalogAccess(runtime.scope, initialProjects, memberships)
  const form = useForm({
    defaultValues: {
      workspaceSlug: hasSingleItem(writable) ? writable[0].slug : '',
      name: '',
      key: '',
      description: '',
    },
    validators: {
      onChange: Schema.toStandardSchemaV1(CreateProjectInputSchema),
      onSubmit: Schema.toStandardSchemaV1(CreateProjectInputSchema),
    },
  })
  useEffect(() => {
    if (result?.ok === true && disclosure.current) {
      disclosure.current.open = false
    }
  }, [result])
  const deriveUntouchedKey = useCallback(
    (value: string) => {
      if (form.getFieldMeta('key')?.isTouched !== true) {
        form.setFieldValue('key', deriveKey(value))
      }
    },
    [form],
  )
  const validateSubmit = useCallback(
    (event: SubmitEvent<HTMLFormElement>) => {
      if (!form.state.canSubmit) {
        event.preventDefault()
      }
    },
    [form],
  )
  if (accessPending) {
    return renderProjectAccessPending()
  }
  const renderWorkspaceField = (): JSX.Element => (
    <div>
      <p className='m-0 mb-1 text-xs font-semibold text-text-muted'>Workspace</p>
      <form.Field name='workspaceSlug'>
        {(field) => <WorkspaceChoice field={field} writable={writable} pending={pending} />}
      </form.Field>
    </div>
  )
  const renderProjectFields = (): JSX.Element => (
    <div className='grid gap-3 sm:grid-cols-[2fr_1fr_3fr]'>
      <form.Field name='name'>
        {(field) => <ProjectNameInput field={field} formId={formId} deriveUntouchedKey={deriveUntouchedKey} />}
      </form.Field>
      <form.Field name='key'>{(field) => <ProjectKeyInput field={field} formId={formId} />}</form.Field>
      <form.Field name='description'>{(field) => <ProjectDescriptionInput field={field} formId={formId} />}</form.Field>
    </div>
  )
  const renderCreateProjectForm = (): JSX.Element => (
    <form
      action={formAction}
      onSubmit={validateSubmit}
      className='bg-surface border border-border rounded-lg p-4 mt-3 flex flex-col gap-3'
    >
      {renderWorkspaceField()}
      {renderProjectFields()}
      {renderCreationErrors(form.state.errors, result)}
      <form.Subscribe<boolean> selector={selectCanSubmit}>
        {(canSubmit) =>
          renderCreateProjectActions(canSubmit, pending, () => {
            if (disclosure.current) {
              disclosure.current.open = false
            }
          })
        }
      </form.Subscribe>
    </form>
  )
  return (
    <>
      <h1 className='mb-6 text-2xl font-semibold'>Projects</h1>
      {renderCatalogControls(url, { showArchived, isPublicViewer, canCreate: Array.isArrayNonEmpty(writable) })}
      {Array.isArrayNonEmpty(writable) && (
        <details ref={disclosure} className='mb-5'>
          <summary className='btn btn-primary text-xs w-fit ml-auto cursor-pointer'>+ New project</summary>
          {renderCreateProjectForm()}
        </details>
      )}
      {renderProjectCatalog(initialProjects)}
    </>
  )
}
