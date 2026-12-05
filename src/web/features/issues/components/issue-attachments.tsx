'use client'

import { Array, Function, Predicate, Schema, String } from 'effect'
import { useCallback, useState, useSyncExternalStore } from 'react'
import type { Dispatch, JSX, ReactNode, SetStateAction } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { Button } from '@/components/ui/button.tsx'
import { addAttachmentLink, deleteAttachment as deleteIssueAttachment } from '@/features/issues/actions.ts'
import { Text, UrlText, useIssueForm } from '@/features/issues/forms.ts'

import { AttachmentUploadForm, UrlLinkForm, WikiPageLinkForm } from './issue-attachment-forms.tsx'
import type { Attachment } from './issue-detail-helpers.ts'
import { formatBytes } from './issue-detail-helpers.ts'
import { SectionDivider } from './issue-detail-ui.tsx'
import { useEditorTrigger } from './use-issue-editor-trigger.ts'
import type { EditorTrigger } from './use-issue-editor-trigger.ts'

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
  onDelete: (id: string) => Promise<void>
}): JSX.Element => {
  const removeAttachment = useCallback(() => {
    void onDelete(attachment.id)
  }, [attachment.id, onDelete])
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
        onClick={removeAttachment}
        aria-label={`Remove ${label}`}
        size='sm'
        // oxlint-disable-next-line react/forbid-component-props -- Keep attachment removal visually secondary and touch-sized.
        className='bg-transparent border-none text-text-muted px-[0.125rem] leading-none min-h-[44px] min-w-[44px]'
      >
        ×
      </Button>
    </div>
  )
}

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
  const deleteAttachment = useCallback(
    async (attachmentId: string): Promise<void> => {
      setDeleteError(undefined)
      try {
        unwrapResult(await deleteIssueAttachment({ workspaceSlug, issueId, attachmentId }))
      } catch (caughtError) {
        setDeleteError(`Couldn't delete attachment: ${globalThis.String(caughtError)}`)
      }
    },
    [workspaceSlug, issueId],
  )

  return { mode, setMode, links, resetForms, deleteAttachment, deleteError }
}

const subscribeHydration = (): (() => void) => Function.constVoid

const renderAttachmentOptions = function renderAttachmentOptions(
  canAddAttachment: boolean,
  {
    wikiTrigger,
    urlTrigger,
    openFile,
    openWiki,
    openUrl,
  }: {
    wikiTrigger: EditorTrigger
    urlTrigger: EditorTrigger
    openFile: () => void
    openWiki: () => void
    openUrl: () => void
  },
): JSX.Element {
  return (
    <fieldset
      aria-label='Add an attachment'
      disabled={!canAddAttachment}
      className='flex min-w-0 flex-wrap gap-x-4 gap-y-2 disabled:opacity-50 max-sm:flex-col max-sm:gap-2'
    >
      <button
        type='button'
        onClick={openFile}
        className='text-sm text-text-muted hover:text-text-base transition-colors flex items-center gap-1 max-sm:min-h-[44px]'
      >
        <span className='text-base leading-none'>+</span>
        <span>Attach file</span>
      </button>
      <button
        ref={wikiTrigger.restore}
        type='button'
        onClick={openWiki}
        className='text-sm text-text-muted hover:text-text-base transition-colors flex items-center gap-1 max-sm:min-h-[44px]'
      >
        <span className='text-base leading-none'>+</span>
        <span>Link wiki page</span>
      </button>
      <button
        ref={urlTrigger.restore}
        type='button'
        onClick={openUrl}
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
  const { opened: markWikiOpened } = wikiTrigger
  const { opened: markUrlOpened } = urlTrigger
  const openFile = useCallback((): void => {
    setMode('file')
  }, [setMode])
  const openWiki = useCallback((): void => {
    markWikiOpened()
    setMode('wiki')
  }, [markWikiOpened, setMode])
  const openUrl = useCallback((): void => {
    markUrlOpened()
    setMode('url')
  }, [markUrlOpened, setMode])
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
              onDelete={deleteAttachment}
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

      {mode === 'none' &&
        renderAttachmentOptions(canAddAttachment, { wikiTrigger, urlTrigger, openFile, openWiki, openUrl })}
    </section>
  )
}
