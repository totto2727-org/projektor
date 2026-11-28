'use client'

import { Predicate, Schema } from 'effect'
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { InputEvent, InputEventHandler, JSX, RefObject } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { MarkdownPreview } from '@/components/markdown/markdown-preview.tsx'
import { Button } from '@/components/ui/button.tsx'
import { updateIssue } from '@/features/issues/actions.ts'
import { BodyText, PointsText, TitleText, useIssueForm } from '@/features/issues/forms.ts'
import { parseStoryPoints } from '@/features/issues/lib/story-points.ts'
import { clearDraft, draftKey, loadDraft, saveDraft } from '@/features/issues/utils/drafts.ts'
import { useUnsavedUnloadGuard } from '@/features/issues/utils/use-unsaved-unload-guard.ts'

import type { IssueData } from './issue-detail-helpers.ts'
import { PencilIcon } from './issue-detail-ui.tsx'
import { IssueMarkdownEditor as MarkdownEditor } from './lazy-markdown-editor.tsx'
import { useInlineEditor } from './use-issue-editor-trigger.ts'
import type { EditorTrigger } from './use-issue-editor-trigger.ts'

const INITIAL_DRAFT_REVISION = 0

const useTextInput = (setValue: (value: string) => void): InputEventHandler<HTMLInputElement> =>
  useCallback(
    (event: InputEvent<HTMLInputElement>): void => {
      setValue(event.currentTarget.value)
    },
    [setValue],
  )

const TitleFormSchema = Schema.Struct({ title: TitleText })

const renderIssueTitle = function renderIssueTitle(
  title: string,
  editButtonId: string,
  { restoreTrigger, startEditTitle }: { restoreTrigger: EditorTrigger['restore']; startEditTitle: () => void },
): JSX.Element {
  return (
    <div className='group flex items-start gap-2'>
      <h1 className='m-0 text-2xl font-bold text-text-base leading-tight'>
        <label htmlFor={editButtonId} className='cursor-pointer' title='Click to edit title'>
          {title}
        </label>
      </h1>
      <button
        ref={restoreTrigger}
        id={editButtonId}
        type='button'
        aria-label='Edit title'
        onClick={startEditTitle}
        title='Edit title'
        className='shrink-0 mt-[0.35rem] text-text-muted opacity-0 group-hover:opacity-100
					transition-opacity rounded p-0.5 hover:text-text-base'
      >
        <PencilIcon />
      </button>
    </div>
  )
}

export const TitleSection = ({
  issue,
  issueId,
  workspaceSlug,
}: {
  issue: IssueData
  issueId: string
  workspaceSlug?: string
}): JSX.Element => {
  const editButtonId = useId()
  const [editingTitle, setEditingTitle, restoreTrigger] = useInlineEditor()
  const titleForm = useIssueForm({ title: '' }, TitleFormSchema)
  const [editTitle, setEditTitle] = titleForm.field('title')
  const [savingTitle, setSavingTitle] = useState(false)
  const [saveTitleError, setSaveTitleError] = useState<string>()
  useUnsavedUnloadGuard(editingTitle && editTitle !== issue.title)

  const onTitleInput = useTextInput(setEditTitle)

  const startEditTitle = useCallback((): void => {
    setEditTitle(issue.title)
    setSaveTitleError(undefined)
    setEditingTitle(true)
  }, [issue.title, setEditTitle, setEditingTitle])

  const cancelEditTitle = useCallback((): void => {
    setEditingTitle(false)
    setSaveTitleError(undefined)
  }, [setEditingTitle])

  const saveTitle = useCallback(async (): Promise<void> => {
    if (!(await titleForm.validate())) {
      setSaveTitleError('Enter a title.')
      return
    }
    setSavingTitle(true)
    setSaveTitleError(undefined)
    try {
      unwrapResult(await updateIssue({ workspaceSlug, issueId, patch: { title: editTitle.trim() } }))
      setEditingTitle(false)
    } catch (caughtError) {
      setSaveTitleError(`Save failed: ${globalThis.String(caughtError)}`)
    }
    setSavingTitle(false)
  }, [titleForm, workspaceSlug, issueId, editTitle, setEditingTitle])

  const onTitleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>): void => {
      if (event.key === 'Enter') {
        void saveTitle()
      }
      if (event.key === 'Escape') {
        cancelEditTitle()
      }
    },
    [saveTitle, cancelEditTitle],
  )

  if (editingTitle) {
    return (
      <div>
        {isNonEmptyText(saveTitleError) && (
          <p role='alert' className='text-danger-text mb-2 text-sm'>
            {saveTitleError}
          </p>
        )}
        <input
          type='text'
          value={editTitle}
          onInput={onTitleInput}
          onKeyDown={onTitleKeyDown}
          disabled={savingTitle}
          aria-label='Issue title'
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- Keyboard activation replaces the trigger with this field.
          autoFocus
          className='w-full text-2xl font-bold text-text-base bg-bg border border-border rounded-md px-3
						py-1.5 mb-2 focus:outline-hidden focus:ring-1 focus:ring-accent'
        />
        <div className='flex gap-2'>
          <Button onClick={asyncEventHandler(saveTitle)} disabled={savingTitle} variant='primary' size='sm'>
            {savingTitle ? 'Saving…' : 'Save'}
          </Button>
          <Button onClick={cancelEditTitle} disabled={savingTitle} variant='outline' size='sm'>
            Cancel
          </Button>
        </div>
      </div>
    )
  }

  return renderIssueTitle(issue.title, editButtonId, { restoreTrigger, startEditTitle })
}

interface BodyDraftPresence {
  getSnapshot: () => boolean
  subscribe: (notify: () => void) => () => void
  update: (present: boolean) => void
}

const createBodyDraftPresence = function createBodyDraftPresence(key: string): BodyDraftPresence {
  const snapshot: { present: boolean; notify?: () => void } = { present: false }
  return {
    getSnapshot: (): boolean => snapshot.present,
    subscribe: (notify: () => void) => {
      // Loading a draft can remove expired storage entries, so read it after commit.
      snapshot.present = Predicate.isNotNullish(loadDraft(key))
      snapshot.notify = notify
      notify()
      return () => {
        snapshot.notify = undefined
      }
    },
    update: (present: boolean): void => {
      snapshot.present = present
      snapshot.notify?.()
    },
  }
}

const serverBodyDraftPresence = (): boolean => false

const BodyFormSchema = Schema.Struct({ body: BodyText })

interface BodyEditor {
  editingBody: boolean
  editBody: string
  savingBody: boolean
  saveBodyError: string | undefined
  hasDraft: boolean
  bodyRef: RefObject<HTMLDivElement | null>
  startEditBody: (fromDraft?: boolean) => void
  updateBody: (value: string) => void
  cancelEditBody: () => void
  saveBody: () => Promise<void>
}

interface BodySectionProps {
  issue: IssueData
  issueId: string
  workspaceSlug?: string
  currentUserId: string | null
}

const useBodyEditor = function useBodyEditor({
  issue,
  issueId,
  workspaceSlug,
  currentUserId,
}: BodySectionProps): BodyEditor {
  const [editingBody, setEditingBody] = useState(false)
  const bodyForm = useIssueForm({ body: '' }, BodyFormSchema)
  const [editBody, setEditBody] = bodyForm.field('body')
  const [submittingBody, setSubmittingBody] = useState(false)
  const [awaitingBody, setAwaitingBody] = useState<{ body: string; key: string }>()
  const [saveBodyError, setSaveBodyError] = useState<string>()
  useUnsavedUnloadGuard(editingBody && editBody !== (issue.body ?? ''))
  const key = draftKey(workspaceSlug, `${currentUserId ?? '-'}:${issueId}`, 'body')
  const draftPresence = useMemo(() => createBodyDraftPresence(key), [key])
  const hasDraft = useSyncExternalStore(draftPresence.subscribe, draftPresence.getSnapshot, serverBodyDraftPresence)
  const bodyRevision = useRef(INITIAL_DRAFT_REVISION)
  const bodyRef = useRef<HTMLDivElement>(null)

  if (editingBody && awaitingBody?.key === key && (issue.body ?? '') === awaitingBody.body) {
    setEditingBody(false)
  }
  useEffect(() => {
    if (!editingBody && awaitingBody?.key === key) {
      clearDraft(key)
      draftPresence.update(false)
    }
  }, [awaitingBody, draftPresence, editingBody, key])

  const startEditBody = useCallback(
    (fromDraft = false): void => {
      const body = fromDraft ? (loadDraft(key) ?? issue.body) : issue.body
      setAwaitingBody(undefined)
      setEditBody(body ?? '')
      setSaveBodyError(undefined)
      setEditingBody(true)
    },
    [issue.body, key, setEditBody],
  )

  const updateBody = function updateBody(value: string): void {
    setAwaitingBody(undefined)
    bodyRevision.current += 1
    setEditBody(value)
    saveDraft(key, value)
    draftPresence.update(Boolean(value.trim()))
  }

  const cancelEditBody = function cancelEditBody(): void {
    setEditingBody(false)
    setSaveBodyError(undefined)
    clearDraft(key)
    draftPresence.update(false)
  }

  const saveBody = async function saveBody(): Promise<void> {
    const revision = bodyRevision.current
    const submittedBody = editBody
    if (!(await bodyForm.validate())) {
      return
    }
    setSubmittingBody(true)
    setSaveBodyError(undefined)
    try {
      unwrapResult(await updateIssue({ workspaceSlug, issueId, patch: { body: submittedBody } }))
      // Native ServerFn results settle before the refreshed React tree commits.
      // Keep the draft visible until canonical props acknowledge this exact save.
      if (bodyRevision.current === revision) {
        setAwaitingBody({ body: submittedBody, key })
      }
    } catch (caughtError) {
      setSaveBodyError(`Save failed: ${globalThis.String(caughtError)}`)
    }
    setSubmittingBody(false)
  }

  return {
    editingBody,
    editBody,
    savingBody: submittingBody || (editingBody && Boolean(awaitingBody)),
    saveBodyError,
    hasDraft,
    bodyRef,
    startEditBody,
    updateBody,
    cancelEditBody,
    saveBody,
  }
}

const BodyEditForm = ({
  editBody,
  updateBody,
  saveBody,
  cancelEditBody,
  savingBody,
}: {
  editBody: string
  updateBody: (value: string) => void
  saveBody: () => void
  cancelEditBody: () => void
  savingBody: boolean
}): JSX.Element => (
  <div>
    <div className='mb-2'>
      <MarkdownEditor value={editBody} onChange={updateBody} minHeight='240px' />
    </div>
    <div className='flex gap-2'>
      <Button onClick={saveBody} disabled={savingBody} variant='primary'>
        {savingBody ? 'Saving…' : 'Save'}
      </Button>
      <Button onClick={cancelEditBody} disabled={savingBody} variant='outline'>
        Cancel
      </Button>
    </div>
  </div>
)

export const BodySection = (props: BodySectionProps): JSX.Element => {
  const { issue } = props
  const {
    editingBody,
    editBody,
    savingBody,
    saveBodyError,
    hasDraft,
    startEditBody,
    updateBody,
    cancelEditBody,
    saveBody,
  } = useBodyEditor(props)

  const editDescription = useCallback(() => {
    startEditBody()
  }, [startEditBody])
  const resumeBodyDraft = useCallback(() => {
    startEditBody(true)
  }, [startEditBody])

  const renderEditDescriptionButton = (): JSX.Element => (
    <button
      type='button'
      onClick={editDescription}
      title='Edit description'
      className='text-text-muted hover:text-text-base transition-colors rounded p-0.5'
    >
      <PencilIcon />
    </button>
  )
  const renderBody = (): JSX.Element => {
    if (editingBody) {
      return (
        <BodyEditForm
          editBody={editBody}
          updateBody={updateBody}
          saveBody={asyncEventHandler(saveBody)}
          cancelEditBody={cancelEditBody}
          savingBody={savingBody}
        />
      )
    }
    return isNonEmptyText(issue.body) ? (
      <MarkdownPreview
        content={issue.body}
        initial={issue.renderedBody}
        // oxlint-disable-next-line react/forbid-component-props -- Break long issue description words within the preview container.
        className='break-words'
      />
    ) : (
      <p className='text-text-muted italic'>No description.</p>
    )
  }
  return (
    <section className='mb-8'>
      <div className='flex items-center gap-3 mb-4'>
        <span className='text-[0.7rem] font-semibold uppercase tracking-wider text-text-muted whitespace-nowrap'>
          Description
        </span>
        <div className='flex-1 h-px bg-border' />
        {!editingBody && renderEditDescriptionButton()}
      </div>

      {isNonEmptyText(saveBodyError) && (
        <p role='alert' className='text-danger-text mb-2 text-sm'>
          {saveBodyError}
        </p>
      )}

      {!editingBody && hasDraft && (
        <p className='mb-3 text-sm text-text-muted'>
          You have an unsaved description edit.{' '}
          <button
            type='button'
            onClick={resumeBodyDraft}
            className='underline bg-transparent border-0 p-0 text-inherit cursor-pointer font-[inherit]'
          >
            Resume editing
          </button>
        </p>
      )}

      {renderBody()}
    </section>
  )
}

const PointsFormSchema = Schema.Struct({ points: PointsText })

export const PointsField = ({
  issueId,
  workspaceSlug,
  storyPointsValue,
}: {
  issueId: string
  workspaceSlug?: string
  storyPointsValue: string
}): JSX.Element => {
  const [editingPoints, setEditingPoints, restoreTrigger] = useInlineEditor()
  const pointsForm = useIssueForm({ points: '' }, PointsFormSchema)
  const [pointsValue, setPointsValue] = pointsForm.field('points')
  const [savingPoints, setSavingPoints] = useState(false)

  const onPointsInput = useTextInput(setPointsValue)

  const startEditPoints = useCallback((): void => {
    setPointsValue(storyPointsValue)
    setEditingPoints(true)
  }, [storyPointsValue, setPointsValue, setEditingPoints])

  const savePoints = useCallback(async (): Promise<void> => {
    if (!(await pointsForm.validate())) {
      return
    }
    const parsed = parseStoryPoints(pointsValue)
    setSavingPoints(true)
    try {
      unwrapResult(
        await updateIssue({
          workspaceSlug,
          issueId,
          patch: {
            customFields: {
              // oxlint-disable-next-line unicorn/no-null -- An explicit null clears stored story points in the Issue patch.
              story_points: Predicate.isNullish(parsed) ? null : globalThis.String(parsed),
            },
          },
        }),
      )
    } catch {
      // Keep the canonical display on failure. Unsaved editing values are local form state.
    }
    setSavingPoints(false)
    setEditingPoints(false)
  }, [pointsForm, pointsValue, workspaceSlug, issueId, setEditingPoints])

  const onPointsKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>): void => {
      if (event.key === 'Enter') {
        void savePoints()
      }
      if (event.key === 'Escape') {
        setEditingPoints(false)
      }
    },
    [savePoints, setEditingPoints],
  )

  if (editingPoints) {
    return (
      <span className='inline-flex items-center gap-1'>
        <input
          type='number'
          value={pointsValue}
          onInput={onPointsInput}
          onKeyDown={onPointsKeyDown}
          onBlur={asyncEventHandler(savePoints)}
          disabled={savingPoints}
          aria-label='Story points'
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- Keyboard activation replaces the trigger with this field.
          autoFocus
          className='w-16 px-[0.375rem] py-[0.125rem] border border-border rounded text-[0.8rem]
						text-center bg-bg text-text-base'
        />
        <span className='text-xs text-text-muted'>pts</span>
      </span>
    )
  }

  return (
    <button
      type='button'
      ref={restoreTrigger}
      onClick={startEditPoints}
      title='Edit story points'
      className='inline-flex items-center gap-1.5 text-sm text-text-base hover:text-accent
				transition-colors cursor-pointer bg-transparent border-none p-0 text-left'
    >
      <span>{storyPointsValue ? `${storyPointsValue} pts` : '—'}</span>
      <span className='text-text-muted'>
        <PencilIcon />
      </span>
    </button>
  )
}
