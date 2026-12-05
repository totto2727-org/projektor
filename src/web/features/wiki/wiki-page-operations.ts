'use client'

import { useForm, useSelector } from '@tanstack/react-form'
import { Predicate, Schema, String } from 'effect'
import { useState } from 'react'

import { currentEpochSeconds } from '#contracts/time.ts'
import { uploadInlineImage as uploadEditorImage } from '@/attachment-actions.ts'
import { unwrapResult } from '@/client/functions.ts'
import { formatTimestamp } from '@/features/timestamp.ts'

import {
  deleteWikiAttachment,
  moveWikiPage,
  restoreTrashedWikiPage,
  restoreWikiRevision,
  trashWikiPage,
  verifyWikiPage,
} from './actions.ts'
import type { Attachment } from './attachment-entry.tsx'
import { MoveFields } from './form-schemas.ts'
import type { WikiRevision } from './revisions-history.tsx'
import type { WikiPageLoadState } from './wiki-page-data.ts'
import { isWikiSaveConflict } from './wiki-page-editing.ts'
import type { WikiPageData, WikiSeed } from './wiki-page-model.ts'
import { useWikiSeed } from './wiki-seed-context.ts'
import type { UndoToast } from './wiki-undo-toast.tsx'

const undeleteWikiPage = async function undeleteWikiPage(
  id: string,
  workspaceSlug?: string,
): Promise<{ slug: string }> {
  return unwrapResult(await restoreTrashedWikiPage({ pageId: id, workspaceSlug }))
}

export interface WikiAttachmentState {
  attachments: WikiSeed['attachments']
  uploadFormOpen: boolean
  setUploadFormOpen: React.Dispatch<React.SetStateAction<boolean>>
  uploadError: string | undefined
  cancelUpload: () => void
  deleteAttachment: (attachmentId: string) => Promise<void>
  uploadInlineImage: (file: File) => Promise<string | undefined>
}

export const useWikiAttachments = function useWikiAttachments(
  workspaceSlug: string | undefined,
  page: WikiPageData | undefined,
): WikiAttachmentState {
  const seed = useWikiSeed()
  const [uploadFormOpen, setUploadFormOpen] = useState(false)
  const [uploadError, setUploadError] = useState<string>()
  const [inlineAttachments, setInlineAttachments] = useState<Attachment[]>([])
  const attachments = [
    ...seed.attachments,
    ...inlineAttachments.filter((file) => !seed.attachments.some((current) => current.id === file.id)),
  ]
  const cancelUpload = function cancelUpload(): void {
    setUploadFormOpen(false)
    setUploadError(undefined)
  }
  const deleteAttachment = async function deleteAttachment(attachmentId: string): Promise<void> {
    if (!page) {
      return
    }
    setUploadError(undefined)
    try {
      unwrapResult(await deleteWikiAttachment({ workspaceSlug, attachmentId }))
      setInlineAttachments((files) => files.filter((file) => file.id !== attachmentId))
    } catch (error) {
      setUploadFormOpen(true)
      setUploadError(`Couldn't delete attachment: ${globalThis.String(error)}`)
    }
  }
  const uploadInlineImage = async function uploadInlineImage(file: File): Promise<string | undefined> {
    if (!page || Predicate.isNullish(workspaceSlug) || String.isEmpty(workspaceSlug)) {
      return undefined
    }
    try {
      // A named ServerFn preserves the draft/cursor while retaining Effront's request-body limit.
      const uploaded = unwrapResult(
        await uploadEditorImage({
          file,
          workspaceSlug,
          entityType: 'wiki_page',
          entityId: page.id,
        }),
      )
      setInlineAttachments((files) => [...files, { ...uploaded, createdAt: currentEpochSeconds() }])
      return `/api/files/${encodeURIComponent(uploaded.id)}?workspace=${encodeURIComponent(workspaceSlug)}`
    } catch (error) {
      setUploadError(globalThis.String(error))
      return undefined
    }
  }
  return {
    attachments,
    uploadFormOpen,
    setUploadFormOpen,
    uploadError,
    cancelUpload,
    deleteAttachment,
    uploadInlineImage,
  }
}

/*
 * PROJ-492 (R10): one-click restore is a client-side convenience — it reads the old
 * revision's content, then resubmits it through the SAME update_wiki_page write path as
 * a normal edit (baseRevisionId + summary), so it gets ordinary optimistic-locking/
 * frontmatter/FTS/link-reindex treatment for free and creates a new revision rather than
 * rewriting history. No dedicated restore endpoint.
 */
export const useWikiRestore = function useWikiRestore(
  workspaceSlug: string | undefined,
  { page, latestRevision }: WikiPageLoadState,
  editing: boolean,
): { restoringId: string | undefined; restore: (revision: WikiRevision) => Promise<void> } {
  const [restoringId, setRestoringId] = useState<string>()

  const restore = async function restore(revision: WikiRevision): Promise<void> {
    if (!page) {
      return
    }
    // PROJ-808: guard the disabled Restore action too. A mid-edit restore races the editor's save on the same revision.
    if (editing) {
      return
    }
    const when = formatTimestamp(revision.created_at)
    if (
      // oxlint-disable-next-line no-alert -- Wait for approval before creating a revision from the selected history entry.
      !globalThis.confirm(
        `Restore this page to the version from ${when}? This creates a new revision — no history is lost.`,
      )
    ) {
      return
    }
    setRestoringId(revision.id)
    try {
      unwrapResult(
        await restoreWikiRevision({
          workspaceSlug,
          slug: page.slug,
          revisionId: revision.id,
          // oxlint-disable-next-line unicorn/no-null -- Restore requires an explicit no-revision precondition.
          baseRevisionId: latestRevision?.id ?? null,
        }),
      )
    } catch (caughtError) {
      if (isWikiSaveConflict(caughtError)) {
        // oxlint-disable-next-line no-alert -- Tell the editor to reload the conflicting revision before attempting another restore.
        alert('This page was changed by someone else since you loaded it. Reload the page before restoring.')
      } else {
        // oxlint-disable-next-line no-alert -- Show the failed restore before the history row accepts another attempt.
        alert(`Restore failed: ${globalThis.String(caughtError)}`)
      }
    }
    setRestoringId(undefined)
  }

  return { restoringId, restore }
}

export interface WikiMoveState {
  moving: boolean
  moveTargetId: string
  setMoveTargetId: (value: string) => void
  moveSaving: boolean
  moveError: string | undefined
  startMove: () => void
  cancelMove: () => void
  submitMove: () => Promise<void>
}

/*
 * PROJ-237: re-parent a page from the page menu. Backend validation (cycle guard,
 * workspace scoping) already exists on PUT /api/wiki/:slug — this is UI-only.
 */
export const useMovePage = function useMovePage(
  workspaceSlug: string | undefined,
  page: WikiPageData | undefined,
): WikiMoveState {
  const [moving, setMoving] = useState(false)
  const moveForm = useForm({
    defaultValues: { parentId: '' },
    validators: { onChange: Schema.toStandardSchemaV1(MoveFields) },
  })
  const moveTargetId = useSelector(moveForm.store, (state) => state.values.parentId)
  const setMoveTargetId = (value: string): void => {
    moveForm.setFieldValue('parentId', value)
  }
  const [moveSaving, setMoveSaving] = useState(false)
  const [moveError, setMoveError] = useState<string>()

  const startMove = function startMove(): void {
    if (!page) {
      return
    }
    setMoveTargetId(page.parent_id ?? '')
    setMoveError(undefined)
    setMoving(true)
  }

  const cancelMove = function cancelMove(): void {
    setMoving(false)
    setMoveError(undefined)
  }

  const submitMove = async function submitMove(): Promise<void> {
    if (!page) {
      return
    }
    setMoveSaving(true)
    setMoveError(undefined)
    try {
      // oxlint-disable-next-line unicorn/no-null -- Null explicitly moves the page to the root.
      unwrapResult(await moveWikiPage({ workspaceSlug, slug: page.slug, parentId: moveTargetId || null }))
      setMoving(false)
    } catch (caughtError) {
      setMoveError(`Move failed: ${globalThis.String(caughtError)}`)
    }
    setMoveSaving(false)
  }

  return {
    moving,
    moveTargetId,
    setMoveTargetId,
    moveSaving,
    moveError,
    startMove,
    cancelMove,
    submitMove,
  }
}

/*
 * PROJ-489 (R7): stamps verified_at/verified_by (server resolves the CALLING user's
 * identity — nothing to pass here) and refetches the page so the header reflects the
 * new freshness state immediately.
 */
export const useWikiVerify = function useWikiVerify(
  workspaceSlug: string | undefined,
  page: WikiPageData | undefined,
): { verifying: boolean; verifyError: string | undefined; verifyPage: () => Promise<void> } {
  const [verifying, setVerifying] = useState(false)
  const [verifyError, setVerifyError] = useState<string>()

  const verifyPage = async function verifyPage(): Promise<void> {
    if (!page) {
      return
    }
    setVerifying(true)
    setVerifyError(undefined)
    try {
      unwrapResult(await verifyWikiPage({ workspaceSlug, slug: page.slug }))
    } catch (caughtError) {
      setVerifyError(`Verify failed: ${globalThis.String(caughtError)}`)
    }
    setVerifying(false)
  }

  return { verifying, verifyError, verifyPage }
}

export interface WikiActions {
  navigateTo: (slug: string) => void
  startCreate: (parentId?: string | null) => void
  submitCreate: () => Promise<void>
  deletePage: () => Promise<void>
}

export const createWikiActions = function createWikiActions(
  args: Readonly<{
    workspaceSlug: string | undefined
    page: WikiPageData | undefined
    setSlug: (nextSlug: string) => void
    setEditing: (isEditing: boolean) => void
    flushDraftNow: () => void
    markPageDeleted: () => void
    rawStartCreate: (parentId?: string | null) => void
    rawSubmitCreate: () => Promise<string | undefined>
    cancelMove: () => void
    /*
     * PROJ-807: shown after a successful delete, with an Undo action that calls the
     * existing trash-undelete endpoint. null dismisses whatever toast is showing.
     */
    showUndoToast: (toast: UndoToast) => void
    navigate: (path: string) => void
  }>,
): WikiActions {
  const { workspaceSlug, page, setSlug, setEditing, markPageDeleted, showUndoToast } = args

  const navigateTo = function navigateTo(slug: string): void {
    args.flushDraftNow()
    args.navigate(slug ? `/wiki/${encodeURIComponent(slug)}` : '/wiki')
  }

  const startCreate = function startCreate(parentId?: string | null): void {
    setEditing(false)
    args.cancelMove()
    args.rawStartCreate(parentId)
  }

  const submitCreate = async function submitCreate(): Promise<void> {
    const createdSlug = await args.rawSubmitCreate()
    if (Predicate.isNotNullish(createdSlug) && String.isNonEmpty(createdSlug)) {
      navigateTo(createdSlug)
    }
  }

  const deletePage = async function deletePage(): Promise<void> {
    if (!page) {
      return
    }
    /*
     * PROJ-807: the backend soft-deletes into a 30-day trash (undeleteWikiPage) —
     * this used to claim the opposite.
     */
    if (
      // oxlint-disable-next-line no-alert -- Let the user cancel before moving the page and its children to trash.
      !globalThis.confirm(
        `Delete "${page.title}"? The page (and any children) will move to trash for 30 days. You can undo this right after, or restore it from the trash later.`,
      )
    ) {
      return
    }
    const deletedPage = page
    try {
      /* The cascade=true option trashes the children together with the page under one
       * trash_batch_id — which is what the dialog promises, and what lets Undo bring
       * the whole subtree back. Without it the API re-parents the children one level
       * up instead, and undelete could only restore the page on its own. */
      unwrapResult(await trashWikiPage({ workspaceSlug, slug: page.slug }))
      markPageDeleted()
      setSlug('')

      showUndoToast({
        // oxlint-disable-next-line rules/no-raw-crypto -- Undo toasts require a fresh UUID to distinguish concurrent operations.
        id: crypto.randomUUID(),
        message: `"${deletedPage.title}" moved to trash.`,
        undo: async () => {
          const restored = await undeleteWikiPage(deletedPage.id, workspaceSlug)
          return restored.slug
        },
        afterUndo: (restoredSlug) => {
          navigateTo(restoredSlug || deletedPage.slug)
        },
      })
    } catch (caughtError) {
      // oxlint-disable-next-line no-alert -- Report the failed trash request while the original page is still visible.
      alert(`Delete failed: ${globalThis.String(caughtError)}`)
    }
  }

  return { navigateTo, startCreate, submitCreate, deletePage }
}
