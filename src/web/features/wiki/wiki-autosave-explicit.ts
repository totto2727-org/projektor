import { Predicate } from 'effect'
import type { RefObject } from 'react'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import type { Published } from '#contracts/web-schemas/wiki.ts'
import { unwrapResult } from '@/client/functions.ts'

import { discardWikiDraft, saveWikiPage } from './actions.ts'
import { EMPTY_DRAFT_QUEUE } from './wiki-autosave-queue.ts'
import type { DraftAutosaveQueue, PendingDraft } from './wiki-autosave-queue.ts'
import type { DraftSnapshot } from './wiki-draft-lifecycle.ts'
import type { WikiPageData } from './wiki-page-model.ts'

type PublishedPage = (typeof Published)['Type']

const blockExplicitQueue = function blockExplicitQueue(
  blockedRef: RefObject<boolean>,
  pendingRef: RefObject<PendingDraft>,
): void {
  blockedRef.current = true
  pendingRef.current = EMPTY_DRAFT_QUEUE
}

const clearPendingIfUnchanged = function clearPendingIfUnchanged(
  pendingRef: RefObject<PendingDraft>,
  title: string,
  content: string,
): void {
  if (
    pendingRef.current !== EMPTY_DRAFT_QUEUE &&
    pendingRef.current.title === title &&
    pendingRef.current.content === content
  ) {
    pendingRef.current = EMPTY_DRAFT_QUEUE
  }
}

const saveWikiPageEdit = async function saveWikiPageEdit(
  workspaceSlug: string | undefined,
  snapshot: DraftSnapshot,
  expectedDraftRevision: string | null,
): Promise<PublishedPage> {
  return unwrapResult(
    await saveWikiPage(
      fieldsInOrder([
        ['workspaceSlug', workspaceSlug],
        ['slug', snapshot.page.slug],
        ['title', snapshot.title],
        ['content', snapshot.content],
        ...(snapshot.precondition.kind === 'unconditional'
          ? []
          : ([
              [
                'baseRevisionId',
                // oxlint-disable-next-line unicorn/no-null -- The publication precondition explicitly requires no revision.
                snapshot.precondition.kind === 'matches' ? snapshot.precondition.revisionId : null,
              ],
            ] as const)),
        ['expectedDraftRevision', expectedDraftRevision],
      ]),
    ),
  )
}

const runExplicitWrite = async function runExplicitWrite<Result>(
  tail: Promise<unknown>,
  write: () => Promise<Result>,
  onFailure: () => void,
): Promise<Result> {
  try {
    await tail
    return await write()
  } catch (error) {
    onFailure()
    throw error
  }
}

export const createExplicitDraftWrites = function createExplicitDraftWrites(
  workspaceSlug: string | undefined,
  queue: DraftAutosaveQueue,
): Readonly<{
  discardDraftNow: (page: WikiPageData, title: string, content: string) => Promise<void>
  publishDraft: (snapshot: DraftSnapshot) => Promise<PublishedPage>
}> {
  const resumeAutosave = (): void => {
    queue.suspendedRef.current = false
    if (queue.pendingRef.current !== EMPTY_DRAFT_QUEUE) {
      queue.drainDrafts()
    }
  }

  // oxlint-disable-next-line typescript/promise-function-async -- Return the queued task itself so its identity and tail settlement order remain unchanged.
  const discardDraftNow = function discardDraftNow(
    draftPage: WikiPageData,
    title: string,
    content: string,
  ): Promise<void> {
    queue.suspendedRef.current = true
    queue.pendingRef.current = EMPTY_DRAFT_QUEUE
    const discardServerDraft = async (): Promise<void> => {
      const result = unwrapResult(
        await discardWikiDraft(
          fieldsInOrder([
            ['workspaceSlug', workspaceSlug],
            ['slug', draftPage.slug],
            ['expectedDraftRevision', queue.revisionRef.current],
          ]),
        ),
      )
      queue.revisionRef.current = result.revision
      queue.serverHasDraftRef.current = false
      queue.lastPersistedRef.current = ''
      clearPendingIfUnchanged(queue.pendingRef, title, content)
    }
    const task = runExplicitWrite(queue.tailRef.current, discardServerDraft, () => {
      blockExplicitQueue(queue.blockedRef, queue.pendingRef)
    })
      // oxlint-disable-next-line promise/prefer-await-to-then -- Awaiting cleanup settles discard earlier and resumes autosave before newer typing replaces the pending edit.
      .finally(resumeAutosave)
    queue.tailRef.current = Promise.allSettled([task])
    return task
  }

  // oxlint-disable-next-line typescript/promise-function-async -- Return the queued task itself so its identity and tail settlement order remain unchanged.
  const publishDraft = function publishDraft(snapshot: DraftSnapshot): Promise<PublishedPage> {
    queue.suspendedRef.current = true
    queue.pendingRef.current = EMPTY_DRAFT_QUEUE
    const task = runExplicitWrite(
      queue.tailRef.current,
      async () => {
        const result = await saveWikiPageEdit(workspaceSlug, snapshot, queue.revisionRef.current)
        if (Predicate.isNullish(result.draftRevision)) {
          blockExplicitQueue(queue.blockedRef, queue.pendingRef)
          queue.setWriteWarning(
            'The page was published, but its saved draft changed. Reopen editing to reconcile it before autosaving.',
          )
        } else {
          queue.revisionRef.current = result.draftRevision
          queue.serverHasDraftRef.current = false
          queue.lastPersistedRef.current = ''
        }
        clearPendingIfUnchanged(queue.pendingRef, snapshot.title, snapshot.content)
        return result
      },
      () => {
        blockExplicitQueue(queue.blockedRef, queue.pendingRef)
      },
    )
      // oxlint-disable-next-line promise/prefer-await-to-then -- Awaiting cleanup settles publish earlier and starts saving the intermediate edit before the latest edit arrives.
      .finally(resumeAutosave)
    queue.tailRef.current = Promise.allSettled([task])
    return task
  }

  return { discardDraftNow, publishDraft }
}
