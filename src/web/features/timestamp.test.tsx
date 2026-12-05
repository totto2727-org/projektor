// @vitest-environment jsdom

import { act } from '@testing-library/react'
import { Fragment, createElement } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, assert, describe, expect, test, vi } from 'vite-plus/test'

import type * as AttachmentActions from '@/attachment-actions.ts'
import { appendToDocumentBody } from '@/client/dom.ts'

import { formatTimestamp, formatTimestampDate } from './timestamp.ts'
import { WikiPageClient } from './wiki/wiki-page-client.tsx'
import type { WikiSeed } from './wiki/wiki-page-client.tsx'

vi.mock(import('./wiki/actions.ts'), () => ({}))
vi.mock(import('@/attachment-actions.ts'), () => ({
  uploadAttachment: vi.fn<typeof AttachmentActions.uploadAttachment>(),
  uploadInlineImage: vi.fn<typeof AttachmentActions.uploadInlineImage>(),
}))
vi.mock(import('@effront/core/query'), () => ({
  query: () => assert.fail('No client bootstrap during SSR'),
}))
vi.mock(import('./wiki/lazy-markdown-editor.tsx'), () => ({ LazyMarkdownEditor: () => createElement(Fragment) }))

const timestamp = 1_791_103_726
const seed = function seed(): WikiSeed {
  return {
    workspaceSlug: 'team',
    projectId: '',
    slug: 'guide',
    mode: 'read',
    brandName: 'Acme',
    publicViewer: false,
    createTitle: '',
    filterType: '',
    filterStatus: '',
    filterTags: '',
    searchQuery: '',
    // oxlint-disable-next-line unicorn/no-null -- The SSR seed contains an explicitly absent draft.
    draft: null,
    draftStatus: 'ready',
    tree: [],
    revisions: [],
    attachments: [],
    templates: [],
    projects: [],
    stalePages: [],
    filteredPages: [],
    searchResults: [],
    page: {
      id: 'page',
      slug: 'guide',
      title: 'Guide',
      content: 'Published',
      // oxlint-disable-next-line unicorn/no-null -- A workspace page has no project ID.
      project_id: null,
      // oxlint-disable-next-line unicorn/no-null -- A root page has no parent ID.
      parent_id: null,
      revisionId: 'rev',
      updated_at: timestamp,
      // oxlint-disable-next-line unicorn/no-null -- The page DTO has no configured type.
      type: null,
      // oxlint-disable-next-line unicorn/no-null -- The page DTO has no configured status.
      status: null,
      tags: [],
      owners: [],
      verified_at: timestamp,
      verified_by: 'Alice',
      // oxlint-disable-next-line unicorn/no-null -- The page DTO has no verification interval.
      verify_interval: null,
      // oxlint-disable-next-line unicorn/no-null -- The SSR seed has no freshness result.
      freshness: null,
    },
  }
}

// oxlint-disable-next-line typescript/unbound-method -- Each mock calls this original on its own Date instance.
const localeString = Date.prototype.toLocaleString
// oxlint-disable-next-line typescript/unbound-method -- Each mock calls this original on its own Date instance.
const localeDateString = Date.prototype.toLocaleDateString
const environment = function environment(locale: string, timeZone: string): void {
  vi.spyOn(Date.prototype, 'toLocaleString').mockImplementation(function formatInEnvironment(
    // oxlint-disable-next-line typescript/no-restricted-types -- The native Date locale method requires its original Date receiver.
    this: Date,
    locales,
    options,
  ) {
    return localeString.call(this, locales ?? locale, { timeZone, ...options })
  })
  vi.spyOn(Date.prototype, 'toLocaleDateString').mockImplementation(function formatDateInEnvironment(
    // oxlint-disable-next-line typescript/no-restricted-types -- The native Date locale method requires its original Date receiver.
    this: Date,
    locales,
    options,
  ) {
    return localeDateString.call(this, locales ?? locale, { timeZone, ...options })
  })
}

describe('covers SSR timestamp hydration', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  test.each([
    [0, '1970-01-01', '00:00:00'],
    [timestamp, '2026-10-04', '08:48:46'],
    [1_798_761_599, '2026-12-31', '23:59:59'],
  ])('formats %s as explicit UTC without locale defaults', (seconds, date, time) => {
    expect(formatTimestamp(seconds)).toBe(`${date} ${time} UTC`)
    expect(formatTimestampDate(seconds)).toBe(`${date} UTC`)
  })

  test('preserves invalid-date display without throwing during SSR', () => {
    expect(formatTimestamp(Number.NaN)).toBe('Invalid Date')
    expect(formatTimestampDate(Number.POSITIVE_INFINITY)).toBe('Invalid Date')
  })

  test.each([
    ['en-US', 'Asia/Tokyo'],
    ['ja-JP', 'Asia/Tokyo'],
    ['en-US', 'America/Los_Angeles'],
  ])('hydrates Wiki timestamps unchanged in %s / %s', async (locale, timeZone) => {
    environment('en-US', 'UTC')
    const initial = seed()
    const element = <WikiPageClient initial={initial} />
    const container = document.createElement('div')
    container.innerHTML = renderToString(element)
    appendToDocumentBody(container)
    const serverText = container.textContent
    const errors: unknown[] = []
    environment(locale, timeZone)
    await using cleanup = new AsyncDisposableStack()
    await act(async () => {
      const root = hydrateRoot(container, element, {
        onRecoverableError: (error) => {
          errors.push(error)
        },
      })
      cleanup.defer(() => {
        act(() => {
          root.unmount()
        })
      })
      await Promise.resolve()
    })
    expect(errors).toStrictEqual([])
    expect(container.textContent).toBe(serverText)
    expect(container.querySelector('footer')?.textContent).toBe('Last updated: 2026-10-04 08:48:46 UTC')
    expect(container.textContent).toContain('Verified 2026-10-04 UTC')
  })
})
