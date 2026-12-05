'use client'

import { query as serverQuery } from '@effront/core/query'
import { Array, Effect, Predicate, Schema } from 'effect'
import { useCallback, useState } from 'react'
import type { InputEvent, JSX, KeyboardEvent } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { Button } from '@/components/ui/button.tsx'
import { Select } from '@/components/ui/select.tsx'
import { addIssueLink, deleteIssueLink, readIssue } from '@/features/issues/actions.ts'
import { IssueReference, useIssueForm } from '@/features/issues/forms.ts'
import { formatIssueRef, normalizeIssueRef } from '@/features/issues/lib/issue-ref.ts'
import { issueUrl } from '@/features/issues/utils/issue-url.ts'

import { issueStatusStyles } from './board-utils.ts'
import type { IssueLink } from './issue-detail-helpers.ts'
import { LINK_TYPE_LABELS, LINK_TYPE_OPTIONS } from './issue-detail-helpers.ts'
import { SectionDivider } from './issue-detail-ui.tsx'
import { useInlineEditor } from './use-issue-editor-trigger.ts'

const LinkItem = ({
  link,
  onRemove,
  workspaceSlug,
}: {
  link: IssueLink
  onRemove: (id: string) => Promise<void>
  workspaceSlug?: string
}): JSX.Element => {
  const ref = formatIssueRef(link.linkedIssueProjectKey, link.linkedIssueNumber)
  const removeCurrentLink = useCallback((): void => {
    void onRemove(link.id)
  }, [onRemove, link.id])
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
        onClick={removeCurrentLink}
        aria-label={`Remove ${ref} link`}
        size='sm'
        // oxlint-disable-next-line react/forbid-component-props -- Keep the relation removal control compact and visually secondary.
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
}): JSX.Element => {
  const changeReference = useCallback(
    (event: InputEvent<HTMLInputElement>): void => {
      setLinkFormRef(event.currentTarget.value)
      setLinkFormError(undefined)
    },
    [setLinkFormRef, setLinkFormError],
  )
  const handleReferenceKey = useCallback(
    (event: KeyboardEvent<HTMLInputElement>): void => {
      if (event.key === 'Enter') {
        onAdd()
      }
      if (event.key === 'Escape') {
        onCancel()
      }
    },
    [onAdd, onCancel],
  )
  return (
    <div className='flex flex-wrap gap-2 items-start max-sm:flex-col'>
      <Select ariaLabel='Link type' value={linkFormType} onChange={setLinkFormType} options={LINK_TYPE_OPTIONS} />
      <input
        type='text'
        value={linkFormRef}
        onInput={changeReference}
        onKeyDown={handleReferenceKey}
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
}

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
          <LinkItem key={link.id} link={link} workspaceSlug={workspaceSlug} onRemove={removeLink} />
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
    // oxlint-disable-next-line rules/no-effect-runtime-run -- A user-initiated link submission owns this reference lookup.
    const issue = unwrapResult(await Effect.runPromise(serverQuery(readIssue)({ issueId: ref, workspaceSlug })))
    return issue.id
  } catch {
    return undefined
  }
}

const groupIssueLinks = (
  links: Readonly<IssueLink[]>,
): { type: IssueLink['type']; label: string; items: IssueLink[] }[] =>
  (['blocked_by', 'blocks', 'relates_to', 'duplicates'] as const)
    .map((type) => ({
      type,
      label: LINK_TYPE_LABELS[type],
      items: links.filter((link) => link.type === type),
    }))
    .filter((linkGroup) => Array.isArrayNonEmpty(linkGroup.items))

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
  const openLinkForm = useCallback((): void => {
    setLinkFormOpen(true)
  }, [setLinkFormOpen])
  const closeLinkForm = useCallback((): void => {
    setLinkFormOpen(false)
  }, [setLinkFormOpen])
  const relationForm = useIssueForm({ type: 'relates_to', ref: '' }, RelationFormSchema)
  const [linkFormType, setLinkFormType] = relationForm.field('type')
  const [linkFormRef, setLinkFormRef] = relationForm.field('ref')
  const [addingLink, setAddingLink] = useState(false)
  const [linkFormError, setLinkFormError] = useState<string>()

  const linksByType = groupIssueLinks(links)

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

      // oxlint-disable-next-line rules/no-effect-runtime-run -- Decode the selected link type at the submission boundary before writing.
      const type = await Effect.runPromise(decodeIssueLinkType(linkFormType))
      unwrapResult(await addIssueLink({ workspaceSlug, issueId, targetIssueId, type }))
      setLinkFormRef('')
      setLinkFormOpen(false)
    } catch (caughtError) {
      setLinkFormError(globalThis.String(caughtError))
    }
    setAddingLink(false)
  }

  const removeLink = useCallback(
    async (linkId: string): Promise<void> => {
      try {
        unwrapResult(await deleteIssueLink({ workspaceSlug, issueId, linkId }))
      } catch {
        // Non-fatal
      }
    },
    [workspaceSlug, issueId],
  )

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
          onCancel={closeLinkForm}
        />
      ) : (
        <button
          ref={restoreTrigger}
          type='button'
          onClick={openLinkForm}
          className='text-sm text-text-muted hover:text-text-base transition-colors flex items-center gap-1'
        >
          <span className='text-base leading-none'>+</span>
          <span>Add relation</span>
        </button>
      )}
    </section>
  )
}
