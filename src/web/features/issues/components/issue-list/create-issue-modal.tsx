'use client'
import { String, Array } from 'effect'
import { useCallback, useId, useMemo } from 'react'
import type { InputEvent, InputEventHandler, JSX } from 'react'

import { hasMultipleItems } from '#contracts/item-count.ts'
import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'
import { Select } from '@/components/ui/select.tsx'
import type { TaskStatus } from '@/features/issues/components/board-utils.ts'
import { IssueMarkdownEditor as MarkdownEditor } from '@/features/issues/components/lazy-markdown-editor.tsx'
import { issuePriorityStyles, PRIORITY_OPTIONS } from '@/features/issues/utils/issue-utils.ts'

import type { CreateIssueModalState, ProjectMeta } from './types.ts'

/*
 * PROJ-566: a caption *sibling*, never a wrapper. A <label> with no `for` binds to
 * its first labelable descendant — for a Select that's the trigger <button>, so the
 * menu's own <li> options (not interactive content) forwarded their clicks to it too.
 * Matches EpicList.tsx's create-epic form; the Select names itself via `ariaLabel`.
 */
const FIELD_CAPTION_CLASS = 'block text-[0.78rem] font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]'

interface CreateIssueModalProps {
  modal: Omit<CreateIssueModalState, 'showCreateModal' | 'openCreateModal'>
  projects: ProjectMeta[]
  taskTypes: { id: string; key: string; name: string }[]
  statuses: TaskStatus[]
}

const CreateIssueModalFields = ({
  modal: {
    createPriority,
    setCreatePriority,
    createProjectId,
    setCreateProjectId,
    createTypeId,
    setCreateTypeId,
    createStatusId,
    setCreateStatusId,
  },
  projects,
  taskTypes,
  statuses,
}: CreateIssueModalProps): JSX.Element => {
  const formId = useId()
  const projectOptions = useMemo(() => projects.map(({ id, name }) => ({ label: name, value: id })), [projects])
  const typeOptions = useMemo(
    () => [{ label: 'No type', value: '' }, ...taskTypes.map(({ id, name }) => ({ label: name, value: id }))],
    [taskTypes],
  )
  const statusOptions = useMemo(
    () => [{ label: 'Default', value: '' }, ...statuses.map(({ id, name }) => ({ label: name, value: id }))],
    [statuses],
  )
  return (
    <div className='flex gap-3 mb-5 flex-wrap items-end'>
      {hasMultipleItems(projects) && (
        <div>
          <label htmlFor={`${formId}-project`} className={FIELD_CAPTION_CLASS}>
            Project
          </label>
          <Select
            id={`${formId}-project`}
            ariaLabel='Select project'
            value={createProjectId}
            onChange={setCreateProjectId}
            options={projectOptions}
          />
        </div>
      )}

      <div>
        <label htmlFor={`${formId}-priority`} className={FIELD_CAPTION_CLASS}>
          Priority
        </label>
        <Select
          id={`${formId}-priority`}
          ariaLabel='Select priority'
          value={createPriority}
          onChange={setCreatePriority}
          capitalize
          options={PRIORITY_OPTIONS}
          buttonStyle={issuePriorityStyles(createPriority).button}
        />
      </div>

      {Array.isArrayNonEmpty(taskTypes) && (
        <div>
          <label htmlFor={`${formId}-type`} className={FIELD_CAPTION_CLASS}>
            Type
          </label>
          <Select
            id={`${formId}-type`}
            ariaLabel='Select type'
            value={createTypeId}
            onChange={setCreateTypeId}
            options={typeOptions}
          />
        </div>
      )}

      {Array.isArrayNonEmpty(statuses) && (
        <div>
          <label htmlFor={`${formId}-status`} className={FIELD_CAPTION_CLASS}>
            Status
          </label>
          <Select
            id={`${formId}-status`}
            ariaLabel='Select status'
            value={createStatusId}
            onChange={setCreateStatusId}
            options={statusOptions}
          />
        </div>
      )}
    </div>
  )
}

const renderCreateIssueTitle = (createTitle: string, onInput: InputEventHandler<HTMLInputElement>): JSX.Element => (
  <div className='mb-[0.875rem]'>
    <label className='block text-[0.78rem] font-semibold text-text-muted uppercase tracking-[0.04em]'>
      Title *
      <input
        type='text'
        name='title'
        maxLength={500}
        value={createTitle}
        onInput={onInput}
        placeholder='Issue title'
        required
        className={[
          'w-full px-3 py-2 border border-border rounded bg-bg text-text-base box-border text-[0.9rem]',
          'font-normal normal-case tracking-normal mt-[0.3rem]',
        ].join(' ')}
      />
    </label>
  </div>
)

export const CreateIssueModal = ({ modal, projects, taskTypes, statuses }: CreateIssueModalProps): JSX.Element => {
  const {
    createTitle,
    setCreateTitle,
    createBody,
    setCreateBody,
    createError,
    submittingCreate,
    submitCreate,
    setShowCreateModal,
  } = modal
  const changeTitle = useCallback(
    (event: InputEvent<HTMLInputElement>): void => {
      setCreateTitle(event.currentTarget.value)
    },
    [setCreateTitle],
  )
  const descriptionId = useId()
  const closeModal = useCallback((): void => {
    setShowCreateModal(false)
  }, [setShowCreateModal])

  const renderCreateIssueContent = (): JSX.Element => (
    <div className='flex-1 min-h-0 overflow-y-auto overscroll-contain px-6'>
      {String.isNonEmpty(createError ?? '') && (
        <p role='alert' className='text-danger-text mb-3 text-sm'>
          {createError}
        </p>
      )}

      {renderCreateIssueTitle(createTitle, changeTitle)}

      <div className='mb-[0.875rem]'>
        <div id={descriptionId} className={FIELD_CAPTION_CLASS}>
          Description
        </div>
        <MarkdownEditor value={createBody} onChange={setCreateBody} minHeight='160px' ariaLabelledBy={descriptionId} />
      </div>

      <CreateIssueModalFields modal={modal} projects={projects} taskTypes={taskTypes} statuses={statuses} />
    </div>
  )

  const renderCreateIssueActions = (): JSX.Element => (
    <div
      className={[
        'shrink-0 sticky bottom-0 flex gap-2 border-t border-border bg-bg px-6 pt-4',
        'pb-[max(1rem,env(safe-area-inset-bottom))]',
      ].join(' ')}
    >
      <Button type='submit' variant='primary' disabled={submittingCreate || !modal.createValid}>
        {submittingCreate ? 'Creating…' : 'Create issue'}
      </Button>
      <Button type='button' variant='outline' onClick={closeModal}>
        Cancel
      </Button>
    </div>
  )

  return (
    <Dialog
      open
      onClose={closeModal}
      ariaLabel='Create new issue'
      // oxlint-disable-next-line react/forbid-component-props -- Preserve the issue dialog scrolling and mobile viewport sizing.
      className='flex flex-col gap-0 p-0 sm:max-w-[660px] overflow-hidden max-sm:h-[90dvh]'
    >
      <h2 className='shrink-0 px-6 pt-6 pb-4 text-lg font-bold text-text-base'>New issue</h2>

      <form action={submitCreate} className='flex flex-col flex-1 min-h-0'>
        {String.isNonEmpty(modal.workspaceSlug ?? '') && (
          <input type='hidden' name='workspaceSlug' value={modal.workspaceSlug} />
        )}
        <input type='hidden' name='projectId' value={modal.createProjectId} />
        <input type='hidden' name='priority' value={modal.createPriority} />
        <input type='hidden' name='body' value={modal.createBody} />
        {modal.createTypeId && <input type='hidden' name='typeId' value={modal.createTypeId} />}
        {modal.createStatusId && <input type='hidden' name='statusId' value={modal.createStatusId} />}
        {renderCreateIssueContent()}

        {/* Stays inside the <form> so the submit button still submits it. */}
        {renderCreateIssueActions()}
      </form>
    </Dialog>
  )
}
