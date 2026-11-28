import { cleanup } from '@testing-library/react'
import { Effect } from 'effect'
import { vi } from 'vite-plus/test'

import type * as AttachmentActions from '@/attachment-actions.ts'

import { saveWikiPage, saveWikiDraft, discardWikiDraft } from './actions.ts'
import type * as Actions from './actions.ts'
import type { navigateFeature } from './navigation.ts'

vi.mock(import('@/attachment-actions.ts'), () => ({
  uploadAttachment: vi.fn<typeof AttachmentActions.uploadAttachment>(),
  uploadInlineImage: vi.fn<typeof AttachmentActions.uploadInlineImage>(),
}))

vi.mock(import('./navigation.ts'), () => ({ navigateFeature: vi.fn<typeof navigateFeature>() }))

vi.mock(import('./actions.ts'), () => ({
  createWikiPage: vi.fn<typeof Actions.createWikiPage>(),
  deleteWikiAttachment: vi.fn<typeof Actions.deleteWikiAttachment>(),
  discardWikiDraft: vi
    .fn<typeof Actions.discardWikiDraft>()
    .mockResolvedValue({ ok: true, value: { ok: true, revision: 'discarded' } }),
  duplicateWikiPage: vi.fn<typeof Actions.duplicateWikiPage>(),
  getWikiDraftState: vi
    .fn<typeof Actions.getWikiDraftState>()
    // oxlint-disable-next-line unicorn/no-null -- The server reports an absent personal draft explicitly in the Wiki DTO.
    .mockResolvedValue({ ok: true, value: { draft: null, revision: null } }),
  // oxlint-disable-next-line unicorn/no-null -- The draft lookup returns a successful null payload for a missing draft.
  getWikiDraft: vi.fn<typeof Actions.getWikiDraft>().mockResolvedValue({ ok: true, value: null }),
  getWikiPage: vi.fn<typeof Actions.getWikiPage>(),
  getWikiRevisionDiff: vi.fn<typeof Actions.getWikiRevisionDiff>(),
  moveWikiPage: vi.fn<typeof Actions.moveWikiPage>(),
  restoreTrashedWikiPage: vi.fn<typeof Actions.restoreTrashedWikiPage>(),
  restoreWikiRevision: vi.fn<typeof Actions.restoreWikiRevision>(),
  saveWikiDraft: vi
    .fn<typeof Actions.saveWikiDraft>()
    .mockResolvedValue({ ok: true, value: { ok: true, pageId: 'page', revision: 'saved', updatedAt: 1 } }),
  saveWikiPage: vi
    .fn<typeof Actions.saveWikiPage>()
    .mockResolvedValue({ ok: true, value: { draftRevision: 'published', ok: true } }),
  trashWikiPage: vi.fn<typeof Actions.trashWikiPage>(),
  verifyWikiPage: vi.fn<typeof Actions.verifyWikiPage>(),
}))
vi.mock(import('@effront/core/query'), () => ({
  query:
    <Args extends Readonly<unknown[]>, Output>(operation: (...args: Args) => Promise<Output>) =>
    (...args: Args) =>
      Effect.promise(async () => operation(...args)),
}))
vi.mock(import('./lazy-markdown-editor.tsx'), async () => import('./wiki-test-markdown-editor.tsx'))

export const resetWikiClient = (): void => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.mocked(saveWikiPage).mockResolvedValue({ ok: true, value: { draftRevision: 'published', ok: true } })
  vi.mocked(saveWikiDraft).mockResolvedValue({
    ok: true,
    value: { ok: true, pageId: 'page', revision: 'saved', updatedAt: 1 },
  })
  vi.mocked(discardWikiDraft).mockResolvedValue({ ok: true, value: { ok: true, revision: 'discarded' } })
}
