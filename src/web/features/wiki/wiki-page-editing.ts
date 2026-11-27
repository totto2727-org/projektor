'use client'

import { query } from '@effront/core/query'
import { useForm, useSelector } from '@tanstack/react-form'
import { Effect, Number, Predicate, Schema } from 'effect'
import { useEffect, useRef, useState } from 'react'

import { HTTP_CONFLICT } from '#contracts/http-status.ts'
import { JSON_NULL } from '#contracts/json-null.ts'
import { isWikiRevisionSpecified } from '#contracts/wiki-revision.ts'
import { FunctionError, unwrapResult } from '@/client/functions.ts'
import { useUnsavedUnloadGuard } from '@/features/issues/utils/use-unsaved-unload-guard.ts'

import { getWikiDraftState, getWikiPage } from './actions.ts'
import { EditFields } from './form-schemas.ts'
import { useServerDraftAutosave } from './wiki-draft-autosave.ts'
import { differsFromPublished } from './wiki-draft-lifecycle.ts'
import type { DraftStatus, ServerDraft, WikiPageData, WikiSeed } from './wiki-page-model.ts'
import type { NavigationWindow } from './wiki-page-reading.ts'
import { useWikiSeed } from './wiki-seed-context.ts'

const LATEST_REVISION_INDEX = 0
const INITIAL_EDIT_VERSION = 0
const INITIAL_EDIT_SESSION = 0

const readServerDraftState = async function readServerDraftState(
  workspaceSlug: string | undefined,
  slug: string,
): Promise<Extract<Awaited<ReturnType<typeof getWikiDraftState>>, { ok: true }>['value']> {
  return unwrapResult(await Effect.runPromise(query(getWikiDraftState)({ workspaceSlug, slug })))
}

const readPublishedPage = async function readPublishedPage(
  workspaceSlug: string | undefined,
  slug: string,
): Promise<Extract<Awaited<ReturnType<typeof getWikiPage>>, { ok: true }>['value']> {
  return unwrapResult(await Effect.runPromise(query(getWikiPage)({ workspaceSlug, slug })))
}

/*
 * PROJ-800: closing or reloading the tab mid-edit asks first when there are unsaved
 * changes — a debounced draft can't be flushed from an unloading page reliably.
 */
const useUnsavedChangesGuard = function useUnsavedChangesGuard(dirty: boolean): void {
  useUnsavedUnloadGuard(dirty)
  useEffect((): (() => void) | undefined => {
    if (!dirty) {
      return undefined
    }
    const onNavigate = (event: NavigateEvent): void => {
      const destination = new URL(event.destination.url)
      if (
        destination.origin === globalThis.location.origin &&
        destination.pathname === globalThis.location.pathname &&
        destination.search === globalThis.location.search
      ) {
        return
      }
      if (
        event.cancelable &&
        // oxlint-disable-next-line no-alert -- Cancel dirty-page navigation synchronously while the navigate event is still cancelable.
        !globalThis.confirm('Leave this page with unsaved changes? Save your changes first to avoid losing them.')
      ) {
        event.preventDefault()
      }
    }
    const browserWindow: NavigationWindow = globalThis
    browserWindow.navigation?.addEventListener('navigate', onNavigate)
    return () => {
      browserWindow.navigation?.removeEventListener('navigate', onNavigate)
    }
  }, [dirty])
}

/*
 * PROJ-507: a 409 means someone else saved this page after we loaded it (PROJ-484's
 * optimistic lock rejected our stale baseRevisionId) — surface that distinctly rather
 * than the generic failure message, so the user knows to reload instead of retrying the
 * A typed ServerFn conflict is distinct from a protocol/network failure.
 */
export const isWikiSaveConflict = function isWikiSaveConflict(failure: unknown): boolean {
  return failure instanceof FunctionError
    ? failure.status === HTTP_CONFLICT
    : globalThis.String(failure).endsWith('failed: 409')
}

const wikiSaveErrorMessage = function wikiSaveErrorMessage(failure: unknown): string {
  if (isWikiSaveConflict(failure)) {
    return (
      'This page was changed by someone else since you started editing. Overwrite it with ' +
      'your version, or copy your text and reload to merge by hand.'
    )
  }
  return `Save failed: ${globalThis.String(failure)}`
}

export interface WikiEditingState {
  editing: boolean
  setEditing: React.Dispatch<React.SetStateAction<boolean>>
  editTitle: string
  setEditTitle: (value: string) => void
  editContent: string
  setEditContent: (value: string) => void
  saving: boolean
  saveError: string | undefined
  overwriteWithMine: (() => Promise<void>) | undefined
  draftBanner: ServerDraft | undefined
  draftWarning: string | undefined
  flushDraftNow: () => void
  startEdit: () => Promise<void>
  restoreDraft: () => void
  discardDraft: () => Promise<void>
  cancelEdit: () => void
  save: () => void
}

const useWikiEditFields = function useWikiEditFields(seed: WikiSeed): Pick<
  WikiEditingState,
  'editTitle' | 'editContent' | 'setEditTitle' | 'setEditContent'
> & {
  baseRevisionId: string | null | undefined
  editVersionRef: React.RefObject<number>
  setBaseRevisionId: (value: string | null | undefined) => void
} {
  const defaultValues: typeof EditFields.Type = {
    title: seed.page?.title ?? '',
    content: seed.page?.content ?? '',
    baseRevisionId: seed.page?.revisionId ?? seed.revisions.at(LATEST_REVISION_INDEX)?.id ?? null,
  }
  const editForm = useForm({
    defaultValues,
    validators: { onChange: Schema.toStandardSchemaV1(EditFields) },
  })
  const {
    title: editTitle,
    content: editContent,
    baseRevisionId,
  } = useSelector(editForm.store, (state) => state.values)
  const editVersionRef = useRef(INITIAL_EDIT_VERSION)
  const setEditTitle = (value: string): void => {
    editVersionRef.current += 1
    editForm.setFieldValue('title', value)
  }
  const setEditContent = (value: string): void => {
    editVersionRef.current += 1
    editForm.setFieldValue('content', value)
  }
  const setBaseRevisionId = (value: string | null | undefined): void => {
    editForm.setFieldValue('baseRevisionId', value)
  }
  return { editTitle, editContent, baseRevisionId, editVersionRef, setEditTitle, setEditContent, setBaseRevisionId }
}

const useWikiEditSession = function useWikiEditSession(): {
  operationRef: React.RefObject<boolean>
  sessionRef: React.RefObject<number>
} {
  const operationRef = useRef(false)
  const sessionRef = useRef(INITIAL_EDIT_SESSION)
  useEffect(
    () => () => {
      sessionRef.current += 1
    },
    [],
  )
  return { operationRef, sessionRef }
}

const useWikiDraftRecovery = (
  seed: WikiSeed,
  workspaceSlug: string | undefined,
  sessionRef: React.RefObject<number>,
): {
  draftBanner: ServerDraft | undefined
  draftStatus: DraftStatus
  setDraftBanner: React.Dispatch<React.SetStateAction<ServerDraft | undefined>>
  setDraftStatus: React.Dispatch<React.SetStateAction<DraftStatus>>
  loadDraftForEdit: (
    page: WikiPageData,
    session: number,
    autosave: Pick<ReturnType<typeof useServerDraftAutosave>, 'adoptDraftState' | 'serverHasDraftRef'>,
  ) => Promise<void>
} => {
  const [draftBanner, setDraftBanner] = useState<ServerDraft | undefined>(
    seed.mode === 'edit' &&
      seed.draft &&
      seed.page &&
      differsFromPublished(seed.page, seed.draft.title, seed.draft.content)
      ? { ...seed.draft, pageChangedSince: seed.draft.baseRevisionId !== seed.page.revisionId }
      : undefined,
  )
  const [draftStatus, setDraftStatus] = useState<DraftStatus>(seed.draftStatus)

  const loadDraftForEdit = async function loadDraftForEdit(
    page: WikiPageData,
    session: number,
    autosave: Pick<ReturnType<typeof useServerDraftAutosave>, 'adoptDraftState' | 'serverHasDraftRef'>,
  ): Promise<void> {
    const { adoptDraftState, serverHasDraftRef } = autosave
    try {
      const state = await readServerDraftState(workspaceSlug, page.slug)
      if (sessionRef.current !== session) {
        return
      }
      adoptDraftState(state)
      const { draft } = state
      /*
       * PROJ-797: offer any draft that differs from what's published, regardless
       * of timestamp order — a publish by someone else after the last autosave
       * used to hide the user's draft silently. The banner notes when the page
       * has changed since the draft was started.
       */
      if (draft && (draft.content !== page.content || draft.title !== page.title)) {
        const pageChangedSince = isWikiRevisionSpecified(page.revisionId)
          ? draft.baseRevisionId !== page.revisionId
          : draft.updatedAt <= page.updated_at
        setDraftBanner({ ...draft, pageChangedSince })
      }
      /*
       * A draft identical to the published page is still a row we may delete if
       * the user types and then reverts.
       */
      serverHasDraftRef.current = Boolean(draft)
      setDraftStatus('ready')
    } catch {
      if (sessionRef.current !== session) {
        return
      }
      /*
       * PROJ-799: we can't tell whether a draft from another device exists, so
       * autosaving now could silently overwrite it. Keep editing, but don't autosave.
       */
      setDraftStatus('failed')
    }
  }

  return { draftBanner, draftStatus, setDraftBanner, setDraftStatus, loadDraftForEdit }
}

export const useWikiEditing = function useWikiEditing(
  workspaceSlug: string | undefined,
  page: WikiPageData | null,
  latestRevisionId: string | null | undefined,
): WikiEditingState {
  const seed = useWikiSeed()
  const [editing, setEditing] = useState(seed.mode === 'edit')
  const { editTitle, editContent, baseRevisionId, editVersionRef, setEditTitle, setEditContent, setBaseRevisionId } =
    useWikiEditFields(seed)
  const { operationRef, sessionRef } = useWikiEditSession()
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string>()
  // PROJ-797: the last save hit a 409 (someone else saved first).
  const [conflict, setConflict] = useState(false)
  const { draftBanner, draftStatus, setDraftBanner, setDraftStatus, loadDraftForEdit } = useWikiDraftRecovery(
    seed,
    workspaceSlug,
    sessionRef,
  )
  /*
   * PROJ-507: the revision id of the content the user actually started editing,
   * frozen at startEdit() time — sent back as baseRevisionId so the server can
   * detect a concurrent edit landing between load and save (PROJ-484's optimistic
   * lock). Using the live `latestRevisionId` at save time instead would defeat the
   * check, since it tracks whatever the page's latest revision is *right now*.
   * An undefined base is omitted from the Core command payload by saveWikiPage and
   * uses the transitional last-write-wins path; explicit null instead asserts that the
   * page has no revisions and can conflict if any exist.
   * PROJ-495: this same value is what the draft autosave stamps as its own
   * baseRevisionId, and restoring a draft snaps it back to the draft's own
   * baseRevisionId — so publishing a restored draft conflict-checks against what the
   * draft actually started from, not whatever the page's latest revision happens to
   * be now.
   */

  const autosave = useServerDraftAutosave({
    workspaceSlug,
    editing,
    editTitle,
    editContent,
    page,
    draftBanner,
    baseRevisionId,
    saving,
    draftStatus,
  })
  const {
    skipLeaveFlushRef,
    serverHasDraftRef,
    flushDraftNow,
    adoptDraftState,
    discardDraftNow,
    publishDraft,
    writeWarning,
    needsReconciliation,
  } = autosave
  useUnsavedChangesGuard(editing && Predicate.isNotNullish(page) && differsFromPublished(page, editTitle, editContent))

  /*
   * PROJ-495: draft is fetched from the server (not just a local check) so it
   * restores across devices, not only after a same-browser crash. Editing opens
   * immediately with the published content; the restore banner appears once the
   * fetch resolves, matching the R10 diff/choice pattern of offering rather than
   * silently applying.
   */
  const startEdit = async function startEdit(): Promise<void> {
    if (!page) {
      return
    }
    const session = Number.increment(sessionRef.current)
    sessionRef.current = session
    setSaveError(undefined)
    setDraftBanner(undefined)
    setDraftStatus('loading')
    serverHasDraftRef.current = false
    /*
     * PROJ-809: prefer the revision read together with this content; the separately
     * fetched revisions list can already include a save that the content predates.
     */
    setBaseRevisionId(isWikiRevisionSpecified(page.revisionId) ? page.revisionId : latestRevisionId)
    setEditTitle(page.title)
    setEditContent(page.content)
    setEditing(true)
    await loadDraftForEdit(page, session, autosave)
  }

  const restoreDraft = function restoreDraft(): void {
    if (!draftBanner) {
      return
    }
    setEditTitle(draftBanner.title)
    setEditContent(draftBanner.content)
    setBaseRevisionId(draftBanner.baseRevisionId)
    setDraftBanner(undefined)
    serverHasDraftRef.current = true
  }

  const discardDraft = async function discardDraft(): Promise<void> {
    if (!page || operationRef.current) {
      return
    }
    operationRef.current = true
    setSaving(true)
    const version = editVersionRef.current
    const session = sessionRef.current
    await (async () => {
      try {
        await discardDraftNow(page, editTitle, editContent)
        if (sessionRef.current !== session) {
          return
        }
        if (editVersionRef.current === version) {
          setEditTitle(page.title)
          setEditContent(page.content)
        }
        setDraftBanner(undefined)
        setDraftStatus('ready')
      } catch (error) {
        if (sessionRef.current === session) {
          setSaveError(wikiSaveErrorMessage(error))
        }
      }
    })().finally(() => {
      operationRef.current = false
      if (sessionRef.current === session) {
        setSaving(false)
      }
    })
  }

  const cancelEdit = function cancelEdit(): void {
    sessionRef.current += 1
    /*
     * PROJ-796: while the restore banner is unresolved, the server draft is the
     * user's unsaved work from elsewhere — leaving must not overwrite it with the
     * published text the editor was opened with.
     */
    if (draftBanner) {
      skipLeaveFlushRef.current = true
    }
    setEditing(false)
    setSaveError(undefined)
    setConflict(false)
    setDraftBanner(undefined)
  }

  const saveWithBase = async function saveWithBase(baseOverride?: string | null): Promise<void> {
    if (!page || operationRef.current) {
      return
    }
    operationRef.current = true
    const version = editVersionRef.current
    const session = sessionRef.current
    const snapshot = {
      page,
      title: editTitle,
      content: editContent,
      base: isWikiRevisionSpecified(baseOverride) ? baseOverride : baseRevisionId,
    }
    const recordSaveFailure = (caughtError: unknown): void => {
      if (sessionRef.current !== session) {
        return
      }
      setSaveError(wikiSaveErrorMessage(caughtError))
      setConflict(isWikiSaveConflict(caughtError))
      setDraftStatus('failed')
    }
    const validateSnapshot = (): boolean => {
      if (!Schema.is(EditFields)({ title: snapshot.title, content: snapshot.content, baseRevisionId: snapshot.base })) {
        setSaveError('Use a title between 1 and 300 characters and content at most 500000 characters.')
        return false
      }
      return true
    }
    const skipPublishedRevisionRefresh = (): boolean => {
      if (sessionRef.current !== session) {
        return true
      }
      if (editVersionRef.current !== version) {
        return false
      }
      skipLeaveFlushRef.current = true
      setEditing(false)
      return true
    }
    setSaving(true)
    setSaveError(undefined)
    setConflict(false)
    await (async () => {
      try {
        if (!validateSnapshot()) {
          return
        }
        if (draftStatus === 'failed' || needsReconciliation()) {
          const state = await readServerDraftState(workspaceSlug, page.slug)
          if (sessionRef.current !== session) {
            return
          }
          const acceptReconciledDraft = (): boolean => {
            adoptDraftState(state)
            setDraftStatus('ready')
            if (state.draft && differsFromPublished(snapshot, state.draft.title, state.draft.content)) {
              setDraftBanner({ ...state.draft, pageChangedSince: state.draft.baseRevisionId !== snapshot.base })
              setSaveError('Review the saved draft before publishing. Your current text has been kept.')
              return false
            }
            return true
          }
          if (!acceptReconciledDraft()) {
            return
          }
        }
        const published = await publishDraft(snapshot)
        if (!skipPublishedRevisionRefresh()) {
          if (Predicate.isNullish(published.draftRevision)) {
            setDraftStatus('failed')
          }
          try {
            const current = await readPublishedPage(workspaceSlug, page.slug)
            if (
              sessionRef.current === session &&
              current.title === snapshot.title &&
              current.content === snapshot.content
            ) {
              setBaseRevisionId(current.revisionId)
            }
          } catch {
            // Keep the prior publication precondition if the refreshed page cannot be read.
          }
        }
      } catch (caughtError) {
        recordSaveFailure(caughtError)
      }
    })().finally(() => {
      operationRef.current = false
      if (sessionRef.current === session) {
        setSaving(false)
      }
    })
  }

  // Wired straight to onClick, so it must not take the event as an argument.
  const save = function save(): void {
    void saveWithBase()
  }

  /*
   * PROJ-797: after a 409 the user is never stuck — this re-reads the page's current
   * revision and saves their text on top of it (a deliberate overwrite). Their text
   * stays in the editor either way, so they can also copy it out instead.
   */
  const overwriteWithMine = async function overwriteWithMine(): Promise<void> {
    if (!page) {
      return
    }
    try {
      const state = await readServerDraftState(workspaceSlug, page.slug)
      adoptDraftState(state)
      setDraftStatus('ready')
      const current = await readPublishedPage(workspaceSlug, page.slug)
      const base = current.revisionId
      setBaseRevisionId(base)
      /*
       * A legacy read without revisionId cannot establish an optimistic base. Send an
       * explicit null so overwrite succeeds only if the page truly has no revisions;
       * a string still guards against the exact revision that was just read.
       */
      await saveWithBase(base ?? JSON_NULL)
    } catch (caughtError) {
      setSaveError(wikiSaveErrorMessage(caughtError))
    }
  }

  return {
    editing,
    setEditing,
    editTitle,
    setEditTitle,
    editContent,
    setEditContent,
    saving,
    saveError,
    overwriteWithMine: conflict ? overwriteWithMine : undefined,
    draftBanner,
    draftWarning:
      editing && draftStatus === 'failed'
        ? "Couldn't check for an unsaved draft from another device, so autosave is off for this edit. Save when you're done."
        : writeWarning,
    flushDraftNow,
    startEdit,
    restoreDraft,
    discardDraft,
    cancelEdit,
    save,
  }
}
