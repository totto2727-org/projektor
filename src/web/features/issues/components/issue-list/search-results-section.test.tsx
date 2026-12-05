// @vitest-environment jsdom

/*
 * SearchResultsSection — mobile viewport test (PROJ-412).
 *
 * Below 640px the desktop table (`max-sm:hidden`) renders nothing, so a
 * mobile-card fallback must render whenever there are results. Only the
 * mobile-card presence is JS-visible in jsdom (see apps/web/src/test/viewport.ts) -
 * the `max-sm:hidden`/`max-sm:flex` CSS itself isn't evaluated here.
 */
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { MOBILE_WIDTH, setViewportWidth } from '@/features/issues/test/viewport.ts'

import { SearchResultsSection } from './search-results-section.tsx'
import type { SearchResult } from './use-issue-search.ts'

const { installIssueMatchMedia } = await vi.hoisted(async () => import('@/features/issues/test/browser.ts'))

const RESULTS: SearchResult[] = [
  {
    id: 'i1',
    number: 1,
    title: 'Fix the thing',
    status: 'in_progress',
    priority: 'high',
    project_id: 'p1',
    project_key: 'PROJ',
    project_name: 'Projektor',
    reviewTargets: [],
  },
]

const NO_RESULTS: SearchResult[] = []

describe('covers SearchResultsSection — mobile viewport', () => {
  beforeEach(installIssueMatchMedia)

  test('renders mobile cards for non-empty results at narrow widths', () => {
    setViewportWidth(MOBILE_WIDTH)
    render(<SearchResultsSection searchLoading={false} searchResults={RESULTS} searchQuery='fix' />)

    expect(screen.getAllByText('Fix the thing')).toHaveLength(2)
  })

  test('shows the loading state regardless of viewport', () => {
    setViewportWidth(MOBILE_WIDTH)
    render(
      <SearchResultsSection
        searchLoading
        // oxlint-disable-next-line unicorn/no-null -- Null means the search has not yet produced results.
        searchResults={null}
        searchQuery='fix'
      />,
    )

    expect(screen.getByText('Searching…')).toBeInstanceOf(Element)
  })

  test('shows the no-results state regardless of viewport', () => {
    setViewportWidth(MOBILE_WIDTH)
    render(<SearchResultsSection searchLoading={false} searchResults={NO_RESULTS} searchQuery='fix' />)

    expect(screen.getByText('No results for «fix»')).toBeInstanceOf(Element)
  })
})
