import { cleanup } from '@testing-library/react'
import { afterEach, vi } from 'vite-plus/test'

import { ISSUE_BOARD_WIDE_MIN_WIDTH } from '@/features/issues/components/board-utils.ts'

vi.mock('../../../attachment-actions', () => ({
  uploadAttachment: vi.fn(),
  uploadInlineImage: vi.fn(),
}))
vi.mock('../actions', () => ({
  createIssue: vi.fn(),
  updateIssue: vi.fn(),
  readIssue: vi.fn(),
  readIssuePage: vi.fn(),
  searchIssues: vi.fn(),
  readComments: vi.fn(),
  addComment: vi.fn(),
  editComment: vi.fn(),
  deleteComment: vi.fn(),
  readLinks: vi.fn(),
  addIssueLink: vi.fn(),
  deleteIssueLink: vi.fn(),
  shareIssue: vi.fn(),
  readAttachments: vi.fn(),
  addAttachmentLink: vi.fn(),
  deleteAttachment: vi.fn(),
  searchWikiAttachments: vi.fn(),
  updateSprint: vi.fn(),
}))
vi.mock('@effront/core/query', async () => {
  const { Effect } = await import('effect')
  return {
    query: (operation: (input: unknown) => Promise<unknown>) => (input: unknown) =>
      Effect.tryPromise({ catch: (error) => error, try: async () => operation(input) }),
  }
})

/** Install the issue board's responsive media query mock for the current test. */
export const installIssueMatchMedia = function installIssueMatchMedia(): void {
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes('max-width')
        ? globalThis.innerWidth < ISSUE_BOARD_WIDE_MIN_WIDTH
        : globalThis.innerWidth >= ISSUE_BOARD_WIDE_MIN_WIDTH,
      media: query,
      // oxlint-disable-next-line unicorn/no-null -- MatchMedia exposes a nullable onchange handler.
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: () => true,
    }),
  })
}

// Register cleanup with the mocks, before the viewport and suite-specific teardown hooks.
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})
