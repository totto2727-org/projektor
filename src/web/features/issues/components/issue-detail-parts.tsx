'use client'
import { query as serverQuery } from '@effront/core/query'
import { String, Array, Predicate, Effect, Function, Schema } from 'effect'
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { SubmitEvent, JSX, ReactNode, RefObject, Dispatch, SetStateAction } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { AttachmentUpload } from '@/components/attachment-upload.tsx'
import { MarkdownPreview } from '@/components/markdown/markdown-preview.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Select } from '@/components/ui/select.tsx'
import {
  addAttachmentLink,
  addComment,
  addIssueLink,
  deleteComment,
  deleteAttachment as deleteIssueAttachment,
  deleteIssueLink,
  editComment,
  readIssue,
  searchWikiAttachments,
  shareIssue,
  updateIssue,
} from '@/features/issues/actions.ts'
import {
  BodyText,
  CommentText,
  IssueReference,
  PointsText,
  Text,
  TitleText,
  UrlText,
  useIssueForm,
} from '@/features/issues/forms.ts'
import { formatIssueRef, normalizeIssueRef } from '@/features/issues/lib/issue-ref.ts'
import { parseStoryPoints } from '@/features/issues/lib/story-points.ts'
import { clearDraft, draftKey, loadDraft, saveDraft } from '@/features/issues/utils/drafts.ts'
import { issueUrl } from '@/features/issues/utils/issue-url.ts'
import { PRIORITY_OPTIONS } from '@/features/issues/utils/issue-utils.ts'
import { useUnsavedUnloadGuard } from '@/features/issues/utils/use-unsaved-unload-guard.ts'

import { issueStatusStyles } from './board-utils.ts'
import type { Attachment, Comment, IssueData, IssueLink, Member, TaskStatus, TaskType } from './issue-detail-helpers.ts'
import {
  formatBytes,
  formatDate,
  LINK_TYPE_LABELS,
  LINK_TYPE_OPTIONS,
  PRIORITY_COLORS,
  relativeTime,
} from './issue-detail-helpers.ts'
import { IssueMarkdownEditor as MarkdownEditor } from './lazy-markdown-editor.tsx'

// Inline editors unmount their trigger. Return focus when it reappears unless the user moved elsewhere.
interface EditorTrigger {
  opened: () => void
  restore: (button: HTMLButtonElement | null) => void
}

const useEditorTrigger = (): EditorTrigger => {
  const pending = useRef(false)
  return {
    opened: () => {
      pending.current = true
    },
    restore: (button: HTMLButtonElement | null) => {
      if (button && pending.current) {
        pending.current = false
        if (button.ownerDocument.activeElement === button.ownerDocument.body) {
          button.focus()
        }
      }
    },
  }
}

const useInlineEditor = (): [boolean, (open: boolean) => void, EditorTrigger['restore']] => {
  const [open, setOpen] = useState(false)
  const { opened, restore } = useEditorTrigger()
  const changeOpen = (next: boolean): void => {
    if (next) {
      opened()
    }
    setOpen(next)
  }
  return [open, changeOpen, restore]
}

const COPY_CONFIRMATION_MS = 2000
const INITIAL_DRAFT_REVISION = 0
const EMPTY_ROLLUP_TOTAL = 0
const WIKI_ATTACHMENT_SEARCH_DELAY_MS = 250

const PencilIcon = (): JSX.Element => (
  <svg
    width='14'
    height='14'
    viewBox='0 0 24 24'
    fill='none'
    stroke='currentColor'
    strokeWidth='2'
    strokeLinecap='round'
    strokeLinejoin='round'
  >
    <title>Edit</title>
    <path d='M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7' />
    <path d='M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z' />
  </svg>
)

const SectionDivider = ({ title }: { title: string }): JSX.Element => (
  <div className='flex items-center gap-3 mb-4'>
    <span className='text-[0.7rem] font-semibold uppercase tracking-wider text-text-muted whitespace-nowrap'>
      {title}
    </span>
    <div className='flex-1 h-px bg-border' />
  </div>
)

const SidebarField = ({ label, children }: { label: string; children: ReactNode }): JSX.Element => (
  <div className='flex items-start gap-2 py-2'>
    <span className='text-[0.7rem] font-medium uppercase tracking-wider text-text-muted w-[4.5rem] shrink-0 pt-[0.2rem]'>
      {label}
    </span>
    <div className='flex-1 min-w-0'>{children}</div>
  </div>
)

const observeClipboardWrite = async (write: Promise<void>): Promise<void> => {
  try {
    await write
  } catch {
    // Clipboard permission failures leave the existing timed confirmation in place.
  }
}

export const RefChip = ({ issueRef, copyUrl }: { issueRef: string; copyUrl: string }): JSX.Element => {
  const [copiedRef, setCopiedRef] = useState(false)

  const copyLink = function copyLink(): void {
    void observeClipboardWrite(navigator.clipboard.writeText(new URL(copyUrl, globalThis.location.origin).href))
    setCopiedRef(true)
    setTimeout(() => {
      setCopiedRef(false)
    }, COPY_CONFIRMATION_MS)
  }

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

  const copyShareUrl = function copyShareUrl(): void {
    if (Predicate.isNullish(shareUrl) || String.isEmpty(shareUrl)) {
      return
    }
    void observeClipboardWrite(navigator.clipboard.writeText(shareUrl))
    setCopiedShare(true)
    setTimeout(() => {
      setCopiedShare(false)
    }, COPY_CONFIRMATION_MS)
  }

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

  const startEditTitle = function startEditTitle(): void {
    setEditTitle(issue.title)
    setSaveTitleError(undefined)
    setEditingTitle(true)
  }

  const cancelEditTitle = function cancelEditTitle(): void {
    setEditingTitle(false)
    setSaveTitleError(undefined)
  }

  const saveTitle = async function saveTitle(): Promise<void> {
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
  }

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
          onInput={(event) => {
            setEditTitle(event.currentTarget.value)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              void saveTitle()
            }
            if (event.key === 'Escape') {
              cancelEditTitle()
            }
          }}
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

  const startEditBody = function startEditBody(fromDraft = false): void {
    setAwaitingBody(undefined)
    const body = fromDraft ? (loadDraft(key) ?? issue.body) : issue.body
    setEditBody(body ?? '')
    setSaveBodyError(undefined)
    setEditingBody(true)
  }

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

  const renderEditDescriptionButton = (): JSX.Element => (
    <button
      type='button'
      onClick={() => {
        startEditBody()
      }}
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
      <MarkdownPreview content={issue.body} initial={issue.renderedBody} className='break-words' />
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
            onClick={() => {
              startEditBody(true)
            }}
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

const LinkItem = ({
  link,
  onRemove,
  workspaceSlug,
}: {
  link: IssueLink
  onRemove: () => void
  workspaceSlug?: string
}): JSX.Element => {
  const ref = formatIssueRef(link.linkedIssueProjectKey, link.linkedIssueNumber)
  return (
    <span
      className='inline-flex items-center gap-[0.375rem] px-2 py-1 border border-border
				rounded-md bg-surface text-[0.8rem]'
    >
      <a
        href={issueUrl(
          {
            project_key: link.linkedIssueProjectKey,
            number: link.linkedIssueNumber,
            title: link.linkedIssueTitle,
            id: link.linkedIssueId,
          },
          workspaceSlug,
        )}
        className='text-accent no-underline inline-flex items-center gap-[0.375rem]'
      >
        <span className='font-mono text-text-muted'>{ref}</span>
        <span className='text-text-base'>{link.linkedIssueTitle}</span>
        {link.linkedIssueStatusCategory && (
          <span
            className='px-[0.375rem] py-[0.0625rem] rounded-[3px] text-[0.7rem] bg-priority-low-bg font-medium'
            style={issueStatusStyles(link.linkedIssueStatusCategory).label}
          >
            {link.linkedIssueStatusCategory.replace('_', ' ')}
          </span>
        )}
      </a>
      <Button
        onClick={onRemove}
        aria-label={`Remove ${ref} link`}
        size='sm'
        className='bg-transparent border-none text-text-muted px-[0.125rem] leading-none'
      >
        ×
      </Button>
    </span>
  )
}

const LinkForm = ({
  linkFormType,
  setLinkFormType,
  linkFormRef,
  setLinkFormRef,
  linkFormError,
  setLinkFormError,
  addingLink,
  onAdd,
  onCancel,
}: {
  linkFormType: string
  setLinkFormType: (linkType: string) => void
  linkFormRef: string
  setLinkFormRef: (issueRef: string) => void
  linkFormError: string | undefined
  setLinkFormError: (error: string | undefined) => void
  addingLink: boolean
  onAdd: () => void
  onCancel: () => void
}): JSX.Element => (
  <div className='flex flex-wrap gap-2 items-start max-sm:flex-col'>
    <Select ariaLabel='Link type' value={linkFormType} onChange={setLinkFormType} options={LINK_TYPE_OPTIONS} />
    <input
      type='text'
      value={linkFormRef}
      onInput={(event) => {
        setLinkFormRef(event.currentTarget.value)
        setLinkFormError(undefined)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          onAdd()
        }
        if (event.key === 'Escape') {
          onCancel()
        }
      }}
      placeholder='PROJ-12'
      aria-label='Related issue reference'
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- Keyboard activation replaces the trigger with this field.
      autoFocus
      className='px-[0.625rem] py-[0.375rem] border border-border rounded text-sm w-28 max-sm:w-full bg-bg text-text-base'
    />
    <Button onClick={onAdd} disabled={addingLink} variant='primary'>
      {addingLink ? 'Adding…' : 'Add'}
    </Button>
    <Button onClick={onCancel} variant='outline'>
      Cancel
    </Button>
    {isNonEmptyText(linkFormError) && (
      <span role='alert' className='text-[0.8rem] text-danger-text self-center'>
        {linkFormError}
      </span>
    )}
  </div>
)

const IssueLinkTypeSchema = Schema.Literals(['blocks', 'blocked_by', 'relates_to', 'duplicates'])
const decodeIssueLinkType = Schema.decodeEffect(Schema.String.pipe(Schema.decodeTo(IssueLinkTypeSchema)))

const renderLinkGroups = function renderLinkGroups(
  linksByType: { type: IssueLink['type']; label: string; items: IssueLink[] }[],
  workspaceSlug: string | undefined,
  removeLink: (id: string) => Promise<void>,
): JSX.Element[] {
  return linksByType.map((group) => (
    <div key={group.type} className='mb-3'>
      <p className='m-0 mb-[0.375rem] text-xs font-semibold text-text-muted uppercase tracking-[0.04em]'>
        {group.label}
      </p>
      <div className='flex flex-wrap gap-2'>
        {group.items.map((link) => (
          <LinkItem
            key={link.id}
            link={link}
            workspaceSlug={workspaceSlug}
            onRemove={() => {
              void removeLink(link.id)
            }}
          />
        ))}
      </div>
    </div>
  ))
}

const RelationFormSchema = Schema.Struct({
  type: Schema.Literals(['blocked_by', 'blocks', 'relates_to', 'duplicates']),
  ref: IssueReference,
})

const resolveLinkTarget = async function resolveLinkTarget(
  ref: string,
  workspaceSlug?: string,
): Promise<string | undefined> {
  try {
    const issue = unwrapResult(await Effect.runPromise(serverQuery(readIssue)({ issueId: ref, workspaceSlug })))
    return issue.id
  } catch {
    return undefined
  }
}

export const RelationsSection = ({
  issueId,
  workspaceSlug,
  links,
}: {
  issueId: string
  workspaceSlug?: string
  links: Readonly<IssueLink[]>
}): JSX.Element => {
  const [linkFormOpen, setLinkFormOpen, restoreTrigger] = useInlineEditor()
  const relationForm = useIssueForm({ type: 'relates_to', ref: '' }, RelationFormSchema)
  const [linkFormType, setLinkFormType] = relationForm.field('type')
  const [linkFormRef, setLinkFormRef] = relationForm.field('ref')
  const [addingLink, setAddingLink] = useState(false)
  const [linkFormError, setLinkFormError] = useState<string>()

  const linksByType = (['blocked_by', 'blocks', 'relates_to', 'duplicates'] as const)
    .map((type) => ({
      type,
      label: LINK_TYPE_LABELS[type],
      items: links.filter((link) => link.type === type),
    }))
    .filter((linkGroup) => Array.isArrayNonEmpty(linkGroup.items))

  const addLink = async function addLink(): Promise<void> {
    const ref = normalizeIssueRef(linkFormRef)
    setLinkFormRef(ref)
    if (!(await relationForm.validate())) {
      setLinkFormError('Format must be KEY-NUMBER (e.g. PROJ-12)')
      return
    }

    setAddingLink(true)
    setLinkFormError(undefined)
    try {
      const targetIssueId = await resolveLinkTarget(ref, workspaceSlug)
      if (Predicate.isNullish(targetIssueId)) {
        setLinkFormError(`Issue ${ref} not found`)
        setAddingLink(false)
        return
      }

      const type = await Effect.runPromise(decodeIssueLinkType(linkFormType))
      unwrapResult(await addIssueLink({ workspaceSlug, issueId, targetIssueId, type }))
      setLinkFormRef('')
      setLinkFormOpen(false)
    } catch (caughtError) {
      setLinkFormError(globalThis.String(caughtError))
    }
    setAddingLink(false)
  }

  const removeLink = async function removeLink(linkId: string): Promise<void> {
    try {
      unwrapResult(await deleteIssueLink({ workspaceSlug, issueId, linkId }))
    } catch {
      // Non-fatal
    }
  }

  return (
    <section className='mb-8'>
      <SectionDivider title={`Relations${Array.isReadonlyArrayNonEmpty(links) ? ` (${links.length})` : ''}`} />

      {Array.isArrayNonEmpty(linksByType) && (
        <div className='mb-4'>{renderLinkGroups(linksByType, workspaceSlug, removeLink)}</div>
      )}

      {linkFormOpen ? (
        <LinkForm
          linkFormType={linkFormType}
          setLinkFormType={setLinkFormType}
          linkFormRef={linkFormRef}
          setLinkFormRef={setLinkFormRef}
          linkFormError={linkFormError}
          setLinkFormError={setLinkFormError}
          addingLink={addingLink}
          onAdd={asyncEventHandler(addLink)}
          onCancel={() => {
            setLinkFormOpen(false)
          }}
        />
      ) : (
        <button
          ref={restoreTrigger}
          type='button'
          onClick={() => {
            setLinkFormOpen(true)
          }}
          className='text-sm text-text-muted hover:text-text-base transition-colors flex items-center gap-1'
        >
          <span className='text-base leading-none'>+</span>
          <span>Add relation</span>
        </button>
      )}
    </section>
  )
}

const attachmentGlyphs = {
  File: (
    <>
      <path d='M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' />
      <path d='M14 2v6h6' />
    </>
  ),
  'Wiki page': (
    <>
      <path d='M4 19.5A2.5 2.5 0 0 1 6.5 17H20' />
      <path d='M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z' />
    </>
  ),
  'External link': (
    <>
      <path d='M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71' />
      <path d='M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71' />
    </>
  ),
}

const AttachmentIcon = ({ title }: { title: keyof typeof attachmentGlyphs }): JSX.Element => (
  <svg
    width='14'
    height='14'
    viewBox='0 0 24 24'
    fill='none'
    stroke='currentColor'
    strokeWidth='2'
    strokeLinecap='round'
    strokeLinejoin='round'
    className='shrink-0'
  >
    <title>{title}</title>
    {attachmentGlyphs[title]}
  </svg>
)

const resolveAttachmentDisplay = function resolveAttachmentDisplay(
  attachment: Attachment,
  qs: string,
): {
  icon: ReactNode
  href?: string
  label: string
  meta?: string
  external: boolean
} {
  if (attachment.kind === 'wiki_ref' && attachment.wikiPage) {
    return {
      icon: <AttachmentIcon title='Wiki page' />,
      href: attachment.wikiPage.url,
      label: attachment.wikiPage.title,
      external: false,
    }
  }
  if (attachment.kind === 'url' && isNonEmptyText(attachment.url)) {
    return {
      icon: <AttachmentIcon title='External link' />,
      href: attachment.url,
      label: attachment.filename || attachment.url,
      external: true,
    }
  }
  if (attachment.kind === 'file') {
    return {
      icon: <AttachmentIcon title='File' />,
      href: `/api/files/${attachment.id}${qs}`,
      label: attachment.filename,
      meta: formatBytes(attachment.size),
      external: true,
    }
  }
  /*
   * A wiki_ref whose target page was deleted, or is no longer visible to this
   * user (project access revoked) — the join comes back empty either way.
   */
  return {
    icon: <AttachmentIcon title='Wiki page' />,
    label: 'Wiki page unavailable',
    external: false,
  }
}

const AttachmentRow = ({
  attachment,
  workspaceSlug,
  onDelete,
}: {
  attachment: Attachment
  workspaceSlug?: string
  onDelete: () => void
}): JSX.Element => {
  const qs =
    Predicate.isNotNullish(workspaceSlug) && String.isNonEmpty(workspaceSlug) ? `?workspace=${workspaceSlug}` : ''
  const { icon, href, label, meta, external } = resolveAttachmentDisplay(attachment, qs)

  return (
    <div className='flex items-center gap-3 px-3 py-2 border border-border rounded-md bg-surface min-h-[44px]'>
      <span className='text-text-muted'>{icon}</span>
      {Predicate.isNotNullish(href) && String.isNonEmpty(href) ? (
        <a
          href={href}
          target={external ? '_blank' : undefined}
          rel={external ? 'noreferrer' : undefined}
          className='text-accent text-sm no-underline hover:underline flex-1 min-w-0 truncate'
        >
          {label}
        </a>
      ) : (
        <span className='text-text-muted text-sm italic flex-1 min-w-0 truncate'>{label}</span>
      )}
      {isNonEmptyText(meta) && <span className='text-xs text-text-muted shrink-0'>{meta}</span>}
      <Button
        onClick={onDelete}
        aria-label={`Remove ${label}`}
        size='sm'
        className='bg-transparent border-none text-text-muted px-[0.125rem] leading-none min-h-[44px] min-w-[44px]'
      >
        ×
      </Button>
    </div>
  )
}

const FileSelectionSchema = Schema.Struct({ filename: Text })

const AttachmentUploadForm = ({
  issueId,
  workspaceSlug,
  onCancel,
}: {
  issueId: string
  workspaceSlug?: string
  onCancel: () => void
}): JSX.Element => {
  const selectionForm = useIssueForm({ filename: '' }, FileSelectionSchema)
  const [filename, setFilename] = selectionForm.field('filename')
  const renderUploadControls = (): JSX.Element => (
    <div className='flex flex-wrap gap-2 items-center max-sm:flex-col max-sm:items-stretch'>
      <label className='relative cursor-pointer max-sm:w-full'>
        <input
          type='file'
          name='file'
          required
          aria-label='Choose file'
          className='sr-only'
          onChange={(event) => {
            setFilename(event.currentTarget.files?.[0]?.name ?? '')
          }}
        />
        <Button
          as='span'
          variant='outline'
          size='sm'
          className='max-sm:w-full max-sm:min-h-[44px] truncate block text-center'
        >
          {filename || 'Choose file'}
        </Button>
      </label>
      <div className='flex gap-2 max-sm:w-full'>
        <Button type='submit' disabled={!filename} variant='primary' className='max-sm:flex-1 max-sm:min-h-[44px]'>
          Upload
        </Button>
        <Button type='button' onClick={onCancel} variant='outline' className='max-sm:flex-1 max-sm:min-h-[44px]'>
          Cancel
        </Button>
      </div>
    </div>
  )
  return (
    <AttachmentUpload workspaceSlug={workspaceSlug ?? ''} entityType='issue' entityId={issueId}>
      {renderUploadControls()}
    </AttachmentUpload>
  )
}

interface WikiSearchResult {
  id: string
  slug: string
  title: string
  project_id: string | null
}

const WikiSearchSchema = Schema.Struct({ query: Text })

const useWikiAttachmentSearch = function useWikiAttachmentSearch(
  query: string,
  workspaceSlug: string | undefined,
): { results: WikiSearchResult[]; searching: boolean; clearResults: () => void } {
  const [results, setResults] = useState<WikiSearchResult[]>([])
  const request = useMemo(() => ({ query, workspaceSlug }), [query, workspaceSlug])
  const [completed, setCompleted] = useState<typeof request>()
  const searching = Boolean(query.trim()) && completed !== request

  useEffect((): (() => void) | undefined => {
    if (!request.query.trim()) {
      return undefined
    }
    let cancelled = false
    const search = async (): Promise<void> => {
      try {
        const response = await Effect.runPromise(
          serverQuery(searchWikiAttachments)({ query: request.query.trim(), workspaceSlug: request.workspaceSlug }),
        )
        const data = unwrapResult(response)
        if (!cancelled) {
          setResults(globalThis.Array.isArray(data) ? data : [])
        }
      } catch {
        if (!cancelled) {
          setResults([])
        }
      }
      if (!cancelled) {
        setCompleted(request)
      }
    }
    const timer = setTimeout(asyncEventHandler(search), WIKI_ATTACHMENT_SEARCH_DELAY_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [request])

  return {
    results,
    searching,
    clearResults: () => {
      setResults([])
    },
  }
}

const WikiPageLinkForm = ({
  workspaceSlug,
  linking,
  linkError,
  setLinkError,
  onLink,
  onCancel,
}: {
  workspaceSlug?: string
  linking: boolean
  linkError: string | undefined
  setLinkError: (error: string | undefined) => void
  onLink: (wikiPageId: string) => void
  onCancel: () => void
}): JSX.Element => {
  const wikiSearchForm = useIssueForm({ query: '' }, WikiSearchSchema)
  const [query, setQuery] = wikiSearchForm.field('query')
  const { results, searching, clearResults } = useWikiAttachmentSearch(query, workspaceSlug)

  const renderWikiSearchResults = (): JSX.Element => (
    <ul className='list-none m-0 p-0 flex flex-col gap-1 max-h-56 overflow-y-auto'>
      {results.map((result) => (
        <li key={result.id}>
          <button
            type='button'
            disabled={linking}
            onClick={() => {
              onLink(result.id)
            }}
            className='w-full text-left px-[0.625rem] py-2 border border-border rounded text-sm
									bg-surface hover:bg-bg transition-colors min-h-[44px]'
          >
            {result.title}
          </button>
        </li>
      ))}
    </ul>
  )
  return (
    <div className='flex flex-col gap-2 max-w-sm max-sm:max-w-none'>
      <input
        type='text'
        value={query}
        onInput={(event) => {
          const { value } = event.currentTarget
          setQuery(value)
          if (!value.trim()) {
            clearResults()
          }
          setLinkError(undefined)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            onCancel()
          }
        }}
        placeholder='Search wiki pages…'
        aria-label='Search wiki pages'
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- Keyboard activation replaces the trigger with this field.
        autoFocus
        disabled={linking}
        className='px-[0.625rem] py-[0.5rem] border border-border rounded text-sm bg-bg text-text-base min-h-[44px]'
      />
      {searching && <p className='text-xs text-text-muted m-0'>Searching…</p>}
      {Array.isArrayNonEmpty(results) && renderWikiSearchResults()}
      <div className='flex gap-2'>
        <Button
          onClick={onCancel}
          disabled={linking}
          variant='outline'
          size='sm'
          className='max-sm:flex-1 max-sm:min-h-[44px]'
        >
          Cancel
        </Button>
      </div>
      {isNonEmptyText(linkError) && (
        <span role='alert' className='text-[0.8rem] text-danger-text'>
          {linkError}
        </span>
      )}
    </div>
  )
}

const UrlLinkForm = ({
  urlValue,
  setUrlValue,
  labelValue,
  setLabelValue,
  linkError,
  setLinkError,
  linking,
  onAdd,
  onCancel,
}: {
  urlValue: string
  setUrlValue: (url: string) => void
  labelValue: string
  setLabelValue: (label: string) => void
  linkError: string | undefined
  setLinkError: (error: string | undefined) => void
  linking: boolean
  onAdd: () => void
  onCancel: () => void
}): JSX.Element => (
  <div className='flex flex-wrap gap-2 items-start max-sm:flex-col'>
    <input
      type='url'
      value={urlValue}
      onInput={(event) => {
        setUrlValue(event.currentTarget.value)
        setLinkError(undefined)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          onAdd()
        }
        if (event.key === 'Escape') {
          onCancel()
        }
      }}
      placeholder='https://example.com/…'
      aria-label='Attachment URL'
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- Keyboard activation replaces the trigger with this field.
      autoFocus
      disabled={linking}
      className='px-[0.625rem] py-[0.375rem] border border-border rounded text-sm flex-1 min-w-[10rem]
					max-sm:w-full bg-bg text-text-base min-h-[44px]'
    />
    <input
      type='text'
      value={labelValue}
      onInput={(event) => {
        setLabelValue(event.currentTarget.value)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          onAdd()
        }
        if (event.key === 'Escape') {
          onCancel()
        }
      }}
      placeholder='Label (optional)'
      disabled={linking}
      className='px-[0.625rem] py-[0.375rem] border border-border rounded text-sm w-40
					max-sm:w-full bg-bg text-text-base min-h-[44px]'
    />
    <div className='flex gap-2 max-sm:w-full'>
      <Button
        onClick={onAdd}
        disabled={linking || !urlValue.trim()}
        variant='primary'
        className='max-sm:flex-1 max-sm:min-h-[44px]'
      >
        {linking ? 'Adding…' : 'Add'}
      </Button>
      <Button onClick={onCancel} disabled={linking} variant='outline' className='max-sm:flex-1 max-sm:min-h-[44px]'>
        Cancel
      </Button>
    </div>
    {isNonEmptyText(linkError) && (
      <span role='alert' className='text-[0.8rem] text-danger-text self-center'>
        {linkError}
      </span>
    )}
  </div>
)

type AttachMode = 'none' | 'file' | 'wiki' | 'url'

const UrlFormSchema = Schema.Struct({ url: UrlText, label: Text })

interface AttachmentLinks {
  linking: boolean
  linkError: string | undefined
  setLinkError: Dispatch<SetStateAction<string | undefined>>
  urlValue: string
  setUrlValue: Dispatch<SetStateAction<string>>
  labelValue: string
  setLabelValue: Dispatch<SetStateAction<string>>
  handleLinkWikiPage: (wikiPageId: string) => Promise<void>
  handleAddUrl: () => Promise<void>
  reset: () => void
}

const useAttachmentLinks = function useAttachmentLinks(
  issueId: string,
  workspaceSlug: string | undefined,
  onDone: () => void,
): AttachmentLinks {
  const [linking, setLinking] = useState(false)
  const [linkError, setLinkError] = useState<string>()
  const urlForm = useIssueForm({ url: '', label: '' }, UrlFormSchema)
  const [urlValue, setUrlValue] = urlForm.field('url')
  const [labelValue, setLabelValue] = urlForm.field('label')

  const reset = function reset(): void {
    setLinkError(undefined)
    setUrlValue('')
    setLabelValue('')
  }

  const handleLinkWikiPage = async function handleLinkWikiPage(wikiPageId: string): Promise<void> {
    setLinking(true)
    setLinkError(undefined)
    try {
      unwrapResult(await addAttachmentLink({ workspaceSlug, issueId, link: { kind: 'wiki_ref', wikiPageId } }))
      reset()
      onDone()
    } catch (caughtError) {
      setLinkError(globalThis.String(caughtError))
    }
    setLinking(false)
  }

  const handleAddUrl = async function handleAddUrl(): Promise<void> {
    if (!(await urlForm.validate())) {
      setLinkError('Enter a valid URL.')
      return
    }
    setLinking(true)
    setLinkError(undefined)
    try {
      unwrapResult(
        await addAttachmentLink({
          workspaceSlug,
          issueId,
          link: { kind: 'url', url: urlValue.trim(), label: labelValue.trim() || undefined },
        }),
      )
      reset()
      onDone()
    } catch (caughtError) {
      setLinkError(globalThis.String(caughtError))
    }
    setLinking(false)
  }

  return {
    linking,
    linkError,
    setLinkError,
    urlValue,
    setUrlValue,
    labelValue,
    setLabelValue,
    handleLinkWikiPage,
    handleAddUrl,
    reset,
  }
}

interface AttachmentForms {
  mode: AttachMode
  setMode: Dispatch<SetStateAction<AttachMode>>
  links: AttachmentLinks
  resetForms: () => void
  deleteAttachment: (attachmentId: string) => Promise<void>
  deleteError: string | undefined
}

const useAttachmentForms = function useAttachmentForms(
  issueId: string,
  workspaceSlug: string | undefined,
): AttachmentForms {
  const [mode, setMode] = useState<AttachMode>('none')

  const links = useAttachmentLinks(issueId, workspaceSlug, () => {
    setMode('none')
  })

  const resetForms = function resetForms(): void {
    setMode('none')
    links.reset()
  }

  // PROJ-876: a failed delete is shown, not swallowed.
  const [deleteError, setDeleteError] = useState<string>()
  const deleteAttachment = async function deleteAttachment(attachmentId: string): Promise<void> {
    setDeleteError(undefined)
    try {
      unwrapResult(await deleteIssueAttachment({ workspaceSlug, issueId, attachmentId }))
    } catch (caughtError) {
      setDeleteError(`Couldn't delete attachment: ${globalThis.String(caughtError)}`)
    }
  }

  return { mode, setMode, links, resetForms, deleteAttachment, deleteError }
}

const subscribeHydration = (): (() => void) => Function.constVoid

const renderAttachmentOptions = function renderAttachmentOptions(
  canAddAttachment: boolean,
  setMode: ReturnType<typeof useAttachmentForms>['setMode'],
  { wikiTrigger, urlTrigger }: { wikiTrigger: EditorTrigger; urlTrigger: EditorTrigger },
): JSX.Element {
  return (
    <fieldset
      aria-label='Add an attachment'
      disabled={!canAddAttachment}
      className='flex min-w-0 flex-wrap gap-x-4 gap-y-2 disabled:opacity-50 max-sm:flex-col max-sm:gap-2'
    >
      <button
        type='button'
        onClick={() => {
          setMode('file')
        }}
        className='text-sm text-text-muted hover:text-text-base transition-colors flex items-center gap-1 max-sm:min-h-[44px]'
      >
        <span className='text-base leading-none'>+</span>
        <span>Attach file</span>
      </button>
      <button
        ref={wikiTrigger.restore}
        type='button'
        onClick={() => {
          wikiTrigger.opened()
          setMode('wiki')
        }}
        className='text-sm text-text-muted hover:text-text-base transition-colors flex items-center gap-1 max-sm:min-h-[44px]'
      >
        <span className='text-base leading-none'>+</span>
        <span>Link wiki page</span>
      </button>
      <button
        ref={urlTrigger.restore}
        type='button'
        onClick={() => {
          urlTrigger.opened()
          setMode('url')
        }}
        className='text-sm text-text-muted hover:text-text-base transition-colors flex items-center gap-1 max-sm:min-h-[44px]'
      >
        <span className='text-base leading-none'>+</span>
        <span>Add URL</span>
      </button>
    </fieldset>
  )
}

export const AttachmentsSection = ({
  issueId,
  workspaceSlug,
  attachments,
}: {
  issueId: string
  workspaceSlug?: string
  attachments: Readonly<Attachment[]>
}): JSX.Element => {
  const { mode, setMode, links, resetForms, deleteAttachment, deleteError } = useAttachmentForms(issueId, workspaceSlug)
  const wikiTrigger = useEditorTrigger()
  const urlTrigger = useEditorTrigger()
  const canAddAttachment = useSyncExternalStore(subscribeHydration, Function.constTrue, Function.constFalse)

  return (
    <section className='mb-8'>
      <SectionDivider
        title={`Attachments${Array.isReadonlyArrayNonEmpty(attachments) ? ` (${attachments.length})` : ''}`}
      />

      {isNonEmptyText(deleteError) && (
        <p role='alert' className='mb-2 text-[0.8rem] text-danger-text'>
          {deleteError}
        </p>
      )}
      {Array.isReadonlyArrayNonEmpty(attachments) && (
        <div className='mb-4 flex flex-col gap-2'>
          {attachments.map((attachment) => (
            <AttachmentRow
              key={attachment.id}
              attachment={attachment}
              workspaceSlug={workspaceSlug}
              onDelete={() => {
                void deleteAttachment(attachment.id)
              }}
            />
          ))}
        </div>
      )}

      {mode === 'file' && (
        <AttachmentUploadForm issueId={issueId} workspaceSlug={workspaceSlug} onCancel={resetForms} />
      )}
      {mode === 'wiki' && (
        <WikiPageLinkForm
          workspaceSlug={workspaceSlug}
          linking={links.linking}
          linkError={links.linkError}
          setLinkError={links.setLinkError}
          onLink={asyncEventHandler(links.handleLinkWikiPage)}
          onCancel={resetForms}
        />
      )}
      {mode === 'url' && (
        <UrlLinkForm
          urlValue={links.urlValue}
          setUrlValue={links.setUrlValue}
          labelValue={links.labelValue}
          setLabelValue={links.setLabelValue}
          linkError={links.linkError}
          setLinkError={links.setLinkError}
          linking={links.linking}
          onAdd={asyncEventHandler(links.handleAddUrl)}
          onCancel={resetForms}
        />
      )}

      {mode === 'none' && renderAttachmentOptions(canAddAttachment, setMode, { wikiTrigger, urlTrigger })}
    </section>
  )
}

const CommentItem = ({
  comment,
  isEditing,
  editBody,
  editError,
  saving,
  canModify,
  onStartEdit,
  onCancelEdit,
  onChangeBody,
  onSave,
  onDelete,
}: {
  comment: Comment
  isEditing: boolean
  editBody: string
  editError: string | undefined
  saving: boolean
  canModify: boolean
  onStartEdit: () => void
  onCancelEdit: () => void
  onChangeBody: (body: string) => void
  onSave: () => void
  onDelete: () => void
}): JSX.Element => {
  const renderCommentActions = (): JSX.Element => (
    <div className='flex items-center gap-2'>
      <span className='text-xs text-text-muted' title={formatDate(comment.created_at)}>
        {relativeTime(comment.created_at)}
      </span>
      {canModify && !isEditing && (
        <>
          <Button onClick={onStartEdit} variant='outline' size='sm'>
            Edit
          </Button>
          <Button onClick={onDelete} size='sm' className='bg-transparent border border-danger-text text-danger-text'>
            Delete
          </Button>
        </>
      )}
    </div>
  )
  const renderCommentEditActions = (): JSX.Element => (
    <div className='flex gap-2'>
      <Button onClick={onSave} disabled={saving} variant='primary'>
        {saving ? 'Saving…' : 'Save'}
      </Button>
      <Button onClick={onCancelEdit} disabled={saving} variant='outline'>
        Cancel
      </Button>
    </div>
  )
  return (
    <div className='px-4 py-3 border border-border rounded-lg mb-3 bg-surface shadow-elevation-sm'>
      <div className='flex justify-between mb-[0.375rem]'>
        <span className='font-semibold text-sm text-text-base'>{comment.author_name || comment.author_email}</span>
        {renderCommentActions()}
      </div>
      {isEditing ? (
        <div>
          {isNonEmptyText(editError) && (
            <p role='alert' className='text-danger-text mb-2 text-sm'>
              {editError}
            </p>
          )}
          <textarea
            value={editBody}
            onInput={(event) => {
              onChangeBody(event.currentTarget.value)
            }}
            rows={4}
            className='w-full px-3 py-2 border border-border rounded text-sm resize-y box-border mb-2 bg-bg text-text-base'
          />
          {renderCommentEditActions()}
        </div>
      ) : (
        <MarkdownPreview content={comment.body} initial={comment.renderedBody} className='break-words' />
      )}
    </div>
  )
}

const CommentFormSchema = Schema.Struct({ body: CommentText })

interface CommentEditing {
  editingCommentId: string | undefined
  editCommentBody: string
  setEditCommentBody: (value: string) => void
  savingComment: boolean
  editCommentError: string | undefined
  startEditComment: (comment: Comment) => void
  cancelEditComment: () => void
  saveEditComment: (commentId: string) => Promise<void>
  doDeleteComment: (commentId: string) => Promise<void>
}

const useCommentEditing = function useCommentEditing(
  issueId: string,
  workspaceSlug: string | undefined,
): CommentEditing {
  const [editingCommentId, setEditingCommentId] = useState<string>()
  const editForm = useIssueForm({ body: '' }, CommentFormSchema)
  const [editCommentBody, setEditCommentBody] = editForm.field('body')
  const [savingComment, setSavingComment] = useState(false)
  const [editCommentError, setEditCommentError] = useState<string>()
  const commentRevision = useRef(INITIAL_DRAFT_REVISION)
  const [originalCommentBody, setOriginalCommentBody] = useState('')
  useUnsavedUnloadGuard(Predicate.isNotNullish(editingCommentId) && editCommentBody !== originalCommentBody)

  const startEditComment = function startEditComment(comment: Comment): void {
    commentRevision.current += 1
    setOriginalCommentBody(comment.body)
    setEditingCommentId(comment.id)
    setEditCommentBody(comment.body)
    setEditCommentError(undefined)
  }

  const cancelEditComment = function cancelEditComment(): void {
    setEditingCommentId(undefined)
    setEditCommentError(undefined)
  }

  const updateEditComment = function updateEditComment(value: string): void {
    commentRevision.current += 1
    setEditCommentBody(value)
  }

  const saveEditComment = async function saveEditComment(commentId: string): Promise<void> {
    const revision = commentRevision.current
    const submittedBody = editCommentBody
    if (!(await editForm.validate())) {
      setEditCommentError('Enter a comment.')
      return
    }
    setSavingComment(true)
    setEditCommentError(undefined)
    try {
      unwrapResult(await editComment({ workspaceSlug, issueId, commentId, body: submittedBody }))
      if (commentRevision.current === revision) {
        setEditingCommentId(undefined)
      }
    } catch (caughtError) {
      setEditCommentError(`Save failed: ${globalThis.String(caughtError)}`)
    }
    setSavingComment(false)
  }

  const doDeleteComment = async function doDeleteComment(commentId: string): Promise<void> {
    // oxlint-disable-next-line no-alert -- Let the author cancel before sending the comment deletion request.
    if (!globalThis.confirm('Delete this comment?')) {
      return
    }
    try {
      unwrapResult(await deleteComment({ workspaceSlug, issueId, commentId }))
    } catch {
      // Non-fatal
    }
  }

  return {
    editingCommentId,
    editCommentBody,
    setEditCommentBody: updateEditComment,
    savingComment,
    editCommentError,
    startEditComment,
    cancelEditComment,
    saveEditComment,
    doDeleteComment,
  }
}

interface NewCommentForm {
  newComment: string
  setNewComment: (value: string) => void
  postingComment: boolean
  commentError: string | undefined
  submitComment: (event: SubmitEvent<HTMLFormElement>) => Promise<void>
}

const useNewCommentForm = function useNewCommentForm(
  issueId: string,
  workspaceSlug: string | undefined,
  currentUserId: string | null,
): NewCommentForm {
  const commentForm = useIssueForm({ body: '' }, CommentFormSchema)
  const [newComment, setNewComment] = commentForm.field('body')
  const newCommentRevision = useRef(INITIAL_DRAFT_REVISION)
  const [postingComment, setPostingComment] = useState(false)
  const [commentError, setCommentError] = useState<string>()
  useUnsavedUnloadGuard(String.isNonEmpty(newComment.trim()))
  const key = draftKey(workspaceSlug, `${currentUserId ?? '-'}:${issueId}`, 'comment')

  /*
   * Restore any unsent comment. Keyed on issueId so switching issues picks up that
   * issue's own draft rather than carrying text across.
   */
  useEffect(() => {
    setNewComment(loadDraft(key) ?? '')
  }, [key, setNewComment])

  const updateComment = function updateComment(value: string): void {
    newCommentRevision.current += 1
    setNewComment(value)
    saveDraft(key, value)
  }

  const submitComment = async function submitComment(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const revision = newCommentRevision.current
    const submittedBody = newComment.trim()
    if (!(await commentForm.validate())) {
      setCommentError('Enter a comment.')
      return
    }
    setPostingComment(true)
    setCommentError(undefined)
    try {
      unwrapResult(await addComment({ workspaceSlug, issueId, body: submittedBody }))
      if (newCommentRevision.current === revision) {
        clearDraft(key)
        setNewComment('')
      }
    } catch (caughtError) {
      setCommentError(`Failed to post comment: ${globalThis.String(caughtError)}`)
    }
    setPostingComment(false)
  }

  return { newComment, setNewComment: updateComment, postingComment, commentError, submitComment }
}

export const CommentsSection = ({
  issueId,
  workspaceSlug,
  comments,
  currentUserId,
}: {
  issueId: string
  workspaceSlug?: string
  comments: Readonly<Comment[]>
  currentUserId: string | null
}): JSX.Element => {
  const {
    editingCommentId,
    editCommentBody,
    setEditCommentBody,
    savingComment,
    editCommentError,
    startEditComment,
    cancelEditComment,
    saveEditComment,
    doDeleteComment,
  } = useCommentEditing(issueId, workspaceSlug)

  const { newComment, setNewComment, postingComment, commentError, submitComment } = useNewCommentForm(
    issueId,
    workspaceSlug,
    currentUserId,
  )

  return (
    <section>
      <SectionDivider title={`Comments${Array.isReadonlyArrayNonEmpty(comments) ? ` (${comments.length})` : ''}`} />

      {Array.isReadonlyArrayEmpty(comments) ? (
        <p className='text-text-muted mb-4'>No comments yet.</p>
      ) : (
        <div className='mb-6'>
          {comments.map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              isEditing={editingCommentId === comment.id}
              editBody={editCommentBody}
              editError={editCommentError}
              saving={savingComment}
              canModify={
                !(Predicate.isNullish(currentUserId) || String.isEmpty(currentUserId)) &&
                comment.author_id === currentUserId
              }
              onStartEdit={() => {
                startEditComment(comment)
              }}
              onCancelEdit={cancelEditComment}
              onChangeBody={setEditCommentBody}
              onSave={() => {
                void saveEditComment(comment.id)
              }}
              onDelete={() => {
                void doDeleteComment(comment.id)
              }}
            />
          ))}
        </div>
      )}

      <form onSubmit={asyncEventHandler(submitComment)}>
        {isNonEmptyText(commentError) && (
          <p role='alert' className='text-danger-text mb-2 text-sm'>
            {commentError}
          </p>
        )}
        <textarea
          value={newComment}
          onInput={(event) => {
            setNewComment(event.currentTarget.value)
          }}
          placeholder='Add a comment…'
          rows={4}
          /* Text-base (16px) on phones: below 16px iOS Safari zooms the viewport
           * when the field takes focus. sm:text-sm keeps desktop as it was. */
          className={
            'w-full px-3 py-2 border border-border rounded text-base sm:text-sm ' +
            'resize-y box-border mb-2 bg-bg text-text-base'
          }
        />
        <Button
          type='submit'
          disabled={postingComment || !newComment.trim()}
          variant='primary'
          className='max-sm:w-full min-h-[44px]'
        >
          {postingComment ? 'Posting…' : 'Comment'}
        </Button>
      </form>
    </section>
  )
}

const StatusField = ({
  issue,
  statuses,
  updatingStatus,
  changeStatus,
}: {
  issue: IssueData
  statuses: Readonly<TaskStatus[]>
  updatingStatus: boolean
  changeStatus: (statusId: string) => void
}): JSX.Element => {
  if (Array.isReadonlyArrayNonEmpty(statuses)) {
    return (
      <Select
        ariaLabel='Change status'
        value={issue.status_id ?? ''}
        disabled={updatingStatus}
        onChange={changeStatus}
        options={statuses.map(({ id, name }) => ({ label: name, value: id }))}
        buttonStyle={issueStatusStyles(issue.status_category).button}
      />
    )
  }
  if (isNonEmptyText(issue.status_name)) {
    return (
      <span className='text-sm font-medium' style={issueStatusStyles(issue.status_category).label}>
        {issue.status_name}
      </span>
    )
  }
  return <span className='text-sm text-text-muted'>—</span>
}

const TypeField = ({
  issue,
  taskTypes,
  updatingType,
  typeChangeError,
  changeType,
}: {
  issue: IssueData
  taskTypes: Readonly<TaskType[]>
  updatingType: boolean
  typeChangeError: string | null | undefined
  changeType: (typeId: string) => void
}): JSX.Element => {
  if (Array.isReadonlyArrayNonEmpty(taskTypes)) {
    return (
      <>
        <Select
          ariaLabel='Change type'
          value={issue.type_id ?? ''}
          disabled={updatingType}
          onChange={changeType}
          options={[{ label: 'No type', value: '' }, ...taskTypes.map(({ id, name }) => ({ label: name, value: id }))]}
        />
        {/* PROJ-602: without this, a rejected type change (e.g. demoting an epic
					that still has children) reverts the dropdown with zero explanation. */}
        {isNonEmptyText(typeChangeError) && (
          <p role='alert' className='text-danger-text text-xs mt-1'>
            {typeChangeError}
          </p>
        )}
      </>
    )
  }
  if (isNonEmptyText(issue.type_name)) {
    return <span className='text-sm text-text-base'>{issue.type_name}</span>
  }
  return <span className='text-sm text-text-muted'>—</span>
}

const PointsFormSchema = Schema.Struct({ points: PointsText })

const PointsField = ({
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

  const startEditPoints = function startEditPoints(): void {
    setPointsValue(storyPointsValue)
    setEditingPoints(true)
  }

  const savePoints = async function savePoints(): Promise<void> {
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
          patch: { customFields: { story_points: Predicate.isNullish(parsed) ? parsed : globalThis.String(parsed) } },
        }),
      )
    } catch {
      // Keep the canonical display on failure. Unsaved editing values are local form state.
    }
    setSavingPoints(false)
    setEditingPoints(false)
  }

  if (editingPoints) {
    return (
      <span className='inline-flex items-center gap-1'>
        <input
          type='number'
          value={pointsValue}
          onInput={(event) => {
            setPointsValue(event.currentTarget.value)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              void savePoints()
            }
            if (event.key === 'Escape') {
              setEditingPoints(false)
            }
          }}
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

const renderPriorityField = function renderPriorityField(
  priority: IssueData['priority'],
  updatingPriority: boolean,
  changePriority: (priority: string) => void,
): JSX.Element {
  const priorityStyle = PRIORITY_COLORS[priority] ?? PRIORITY_COLORS.none
  return (
    <SidebarField label='Priority'>
      <Select
        ariaLabel='Change priority'
        value={priority}
        disabled={updatingPriority}
        capitalize
        onChange={changePriority}
        options={PRIORITY_OPTIONS}
        buttonStyle={{
          color: priorityStyle.text,
          background: priorityStyle.bg,
          fontWeight: 500,
          borderColor: 'transparent',
        }}
      />
    </SidebarField>
  )
}

export const SidebarPanel = ({
  issue,
  issueId,
  workspaceSlug,
  statuses,
  taskTypes,
  members,
  updatingStatus,
  updatingPriority,
  updatingAssignee,
  updatingType,
  typeChangeError,
  changeStatus,
  changePriority,
  changeAssignee,
  changeType,
}: {
  issue: IssueData
  issueId: string
  workspaceSlug?: string
  statuses: Readonly<TaskStatus[]>
  taskTypes: Readonly<TaskType[]>
  members: Readonly<Member[]>
  updatingStatus: boolean
  updatingPriority: boolean
  updatingAssignee: boolean
  updatingType: boolean
  typeChangeError: string | null | undefined
  changeStatus: (statusId: string) => void
  changePriority: (priority: string) => void
  changeAssignee: (assigneeId: string) => void
  changeType: (typeId: string) => void
}): JSX.Element => {
  const storyPointsField = issue.customFields.find((field) => field.key === 'story_points')

  const renderAssigneeField = (): JSX.Element => (
    <SidebarField label='Assignee'>
      {Array.isReadonlyArrayNonEmpty(members) ? (
        <Select
          ariaLabel='Change assignee'
          value={issue.assignee_id ?? ''}
          disabled={updatingAssignee}
          onChange={changeAssignee}
          options={[
            { label: 'Unassigned', value: '' },
            ...members.map((member) => ({ value: member.id, label: member.name ?? member.email })),
          ]}
        />
      ) : (
        <span className='text-sm text-text-base'>{issue.assignee_name ?? '—'}</span>
      )}
    </SidebarField>
  )
  const renderProjectIdentity = (): JSX.Element => (
    <span className='text-sm text-text-base'>
      {issue.project_name}
      {isNonEmptyText(issue.project_key) && <span className='text-text-muted'> ({issue.project_key})</span>}
    </span>
  )
  const renderSidebarFields = (): JSX.Element => (
    <div className='rounded-lg border border-border bg-surface px-4 py-2 divide-y divide-border'>
      <SidebarField label='Status'>
        <StatusField issue={issue} statuses={statuses} updatingStatus={updatingStatus} changeStatus={changeStatus} />
      </SidebarField>

      <SidebarField label='Type'>
        <TypeField
          issue={issue}
          taskTypes={taskTypes}
          updatingType={updatingType}
          typeChangeError={typeChangeError}
          changeType={changeType}
        />
      </SidebarField>

      {renderPriorityField(issue.priority, updatingPriority, changePriority)}

      {renderAssigneeField()}

      <SidebarField label='Points'>
        <PointsField issueId={issueId} workspaceSlug={workspaceSlug} storyPointsValue={storyPointsField?.value ?? ''} />
      </SidebarField>

      {isNonEmptyText(issue.project_name) && <SidebarField label='Project'>{renderProjectIdentity()}</SidebarField>}

      <SidebarField label='Created'>
        <span className='text-sm text-text-base'>{formatDate(issue.created_at)}</span>
      </SidebarField>

      <SidebarField label='Updated'>
        <span className='text-sm text-text-base'>{formatDate(issue.updated_at)}</span>
      </SidebarField>
    </div>
  )
  return <div className='w-[240px] shrink-0 max-sm:w-full sticky top-4 self-start'>{renderSidebarFields()}</div>
}
