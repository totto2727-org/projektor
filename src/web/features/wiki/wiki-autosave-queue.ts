'use client'

import { Predicate } from 'effect'
import { useCallback, useRef, useState } from 'react'
import type { RefObject } from 'react'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { unwrapResult } from '@/client/functions.ts'

import { discardWikiDraft, saveWikiDraft } from './actions.ts'
import { differsFromPublished, draftBaseRevisionId } from './wiki-draft-lifecycle.ts'
import type { DraftSnapshot } from './wiki-draft-lifecycle.ts'
import type { ServerDraft } from './wiki-page-model.ts'

export const EMPTY_DRAFT_QUEUE = 'empty'

export type PendingDraft = DraftSnapshot | typeof EMPTY_DRAFT_QUEUE

interface DraftAutosaveState {
  blockedRef: RefObject<boolean>
  lastPersistedRef: RefObject<string>
  pendingRef: RefObject<PendingDraft>
  revisionRef: RefObject<string | null>
  serverHasDraftRef: RefObject<boolean>
  setWriteWarning: (warning: string | undefined) => void
  suspendedRef: RefObject<boolean>
  tailRef: RefObject<Promise<unknown>>
}

export interface DraftAutosaveQueue extends DraftAutosaveState {
  adoptDraftState: (state: { revision: string | null; draft: ServerDraft | null }) => void
  drainDrafts: () => void
  writeWarning: string | undefined
  persistDraft: (snapshot: DraftSnapshot) => void
}

const persistPendingDrafts = async function persistPendingDrafts(
  workspaceSlug: string | undefined,
  state: DraftAutosaveState,
): Promise<void> {
  await state.tailRef.current
  while (state.pendingRef.current !== EMPTY_DRAFT_QUEUE && !state.suspendedRef.current && !state.blockedRef.current) {
    const { page: draftPage, title, content, precondition } = state.pendingRef.current
    state.pendingRef.current = EMPTY_DRAFT_QUEUE
    const fingerprint = JSON.stringify([draftPage.id, title, content, draftBaseRevisionId(precondition)])
    if (state.lastPersistedRef.current !== fingerprint) {
      try {
        if (differsFromPublished(draftPage, title, content)) {
          const result = unwrapResult(
            // oxlint-disable-next-line eslint/no-await-in-loop -- Apply the acknowledged revision before reading the next edit, including edits queued around an explicit publish or discard.
            await saveWikiDraft(
              fieldsInOrder([
                ['workspaceSlug', workspaceSlug],
                ['slug', draftPage.slug],
                ['title', title],
                ['content', content],
                // oxlint-disable-next-line unicorn/no-null -- Draft RPC requires an explicit null when no base revision exists.
                ['baseRevisionId', precondition.kind === 'matches' ? precondition.revisionId : null],
                ['expectedDraftRevision', state.revisionRef.current],
              ]),
            ),
          )
          state.revisionRef.current = result.revision
          state.serverHasDraftRef.current = true
        } else if (state.serverHasDraftRef.current) {
          const result = unwrapResult(
            // oxlint-disable-next-line eslint/no-await-in-loop -- Apply the deletion revision before draining the next edit so an explicit write and later typing keep their send order.
            await discardWikiDraft(
              fieldsInOrder([
                ['workspaceSlug', workspaceSlug],
                ['slug', draftPage.slug],
                ['expectedDraftRevision', state.revisionRef.current],
              ]),
            ),
          )
          state.revisionRef.current = result.revision
          state.serverHasDraftRef.current = false
        }
        // Failed or unacknowledged writes never mark a fingerprint persisted.
        state.lastPersistedRef.current = fingerprint
        state.setWriteWarning(undefined)
      } catch {
        state.blockedRef.current = true
        state.setWriteWarning('Autosave did not complete. Your text is still here. Save before leaving this page.')
        state.pendingRef.current = EMPTY_DRAFT_QUEUE
        break
      }
    }
  }
}

export const useWikiDraftAutosaveQueue = function useWikiDraftAutosaveQueue(
  workspaceSlug: string | undefined,
  initiallyHasDraft: boolean,
  initialRevision: string | null | undefined,
): DraftAutosaveQueue {
  /*
   * PROJ-799: a draft known to this session is the only draft reverting to published
   * text may delete. This state and its acknowledged revision belong to this chain.
   */
  const serverHasDraftRef = useRef(initiallyHasDraft)
  // oxlint-disable-next-line unicorn/no-null -- Draft preconditions require an explicit null for a missing revision.
  const revisionRef = useRef<string | null>(initialRevision ?? null)
  const lastPersistedRef = useRef('')
  // One page-local chain orders autosave, explicit discard and publication.
  const tailRef = useRef<Promise<unknown>>(Promise.resolve())
  const pendingRef = useRef<PendingDraft>(EMPTY_DRAFT_QUEUE)
  const drainingRef = useRef(false)
  const blockedRef = useRef(false)
  const suspendedRef = useRef(false)
  const [writeWarning, setWriteWarning] = useState<string>()

  const drainDrafts = useCallback(() => {
    if (drainingRef.current) {
      return
    }
    drainingRef.current = true
    const state: DraftAutosaveState = {
      blockedRef,
      lastPersistedRef,
      pendingRef,
      revisionRef,
      serverHasDraftRef,
      setWriteWarning,
      suspendedRef,
      tailRef,
    }
    // oxlint-disable-next-line promise/prefer-await-to-then -- Awaiting cleanup starts the queued publish earlier, so autosave writes the intermediate edit before newer typing can replace it.
    const task = persistPendingDrafts(workspaceSlug, state).finally(() => {
      drainingRef.current = false
    })
    tailRef.current = Promise.allSettled([task])
  }, [workspaceSlug])

  const persistDraft = useCallback(
    (snapshot: DraftSnapshot): void => {
      pendingRef.current = snapshot
      drainDrafts()
    },
    [drainDrafts],
  )

  const adoptDraftState = function adoptDraftState(state: {
    revision: string | null
    draft: ServerDraft | null
  }): void {
    revisionRef.current = state.revision
    blockedRef.current = false
    serverHasDraftRef.current = Predicate.isNotNullish(state.draft)
    lastPersistedRef.current = ''
    setWriteWarning(undefined)
  }

  return {
    adoptDraftState,
    blockedRef,
    drainDrafts,
    lastPersistedRef,
    pendingRef,
    persistDraft,
    revisionRef,
    serverHasDraftRef,
    setWriteWarning,
    suspendedRef,
    tailRef,
    writeWarning,
  }
}
