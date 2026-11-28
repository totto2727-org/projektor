'use client'

import type { RefObject } from 'react'

import type { Published } from '#contracts/web-schemas/wiki.ts'

import { createExplicitDraftWrites } from './wiki-autosave-explicit.ts'
import { useWikiDraftAutosaveQueue } from './wiki-autosave-queue.ts'
import { useDraftAutosaveLifecycle } from './wiki-draft-lifecycle.ts'
import type { DraftAutosaveOptions, DraftSnapshot } from './wiki-draft-lifecycle.ts'
import type { ServerDraft, WikiPageData } from './wiki-page-model.ts'
import { useWikiSeed } from './wiki-seed-context.ts'

type PublishedPage = (typeof Published)['Type']

interface ServerDraftAutosave {
  skipLeaveFlushRef: RefObject<boolean>
  serverHasDraftRef: RefObject<boolean>
  flushDraftNow: () => void
  adoptDraftState: (state: { revision: string | null; draft: ServerDraft | null }) => void
  discardDraftNow: (page: WikiPageData, title: string, content: string) => Promise<void>
  publishDraft: (snapshot: DraftSnapshot) => Promise<PublishedPage>
  writeWarning: string | undefined
  needsReconciliation: () => boolean
}

export const useServerDraftAutosave = function useServerDraftAutosave(
  options: DraftAutosaveOptions,
): ServerDraftAutosave {
  const { workspaceSlug } = options
  const seed = useWikiSeed()
  const queue = useWikiDraftAutosaveQueue(
    workspaceSlug,
    seed.mode === 'edit' && Boolean(seed.draft),
    seed.draftRevision,
  )
  const { discardDraftNow, publishDraft } = createExplicitDraftWrites(workspaceSlug, queue)

  const { flushDraftNow, skipLeaveFlushRef } = useDraftAutosaveLifecycle(options, queue.persistDraft)
  return {
    adoptDraftState: queue.adoptDraftState,
    discardDraftNow,
    flushDraftNow,
    needsReconciliation: (): boolean => queue.blockedRef.current,
    publishDraft,
    serverHasDraftRef: queue.serverHasDraftRef,
    skipLeaveFlushRef,
    writeWarning: queue.writeWarning,
  }
}
