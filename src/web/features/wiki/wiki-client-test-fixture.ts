import { act } from '@testing-library/react'
import { vi } from 'vite-plus/test'

import type { WikiSeed } from './wiki-page-model.ts'

export const seed = function seed(
  mode: WikiSeed['mode'] = 'edit',
): WikiSeed & { page: NonNullable<WikiSeed['page']> & { project_id: string | null } } {
  return {
    attachments: [],
    brandName: 'Acme',
    createTitle: '',
    // oxlint-disable-next-line unicorn/no-null -- The server reports an absent personal draft explicitly in the Wiki DTO.
    draft: null,
    draftStatus: 'ready',
    filterStatus: '',
    filterTags: '',
    filterType: '',
    filteredPages: [],
    mode,
    page: {
      content: 'Published',
      // oxlint-disable-next-line unicorn/no-null -- Wiki DTOs expose null freshness when no verification schedule applies.
      freshness: null,
      id: 'page',
      owners: [],
      // oxlint-disable-next-line unicorn/no-null -- A root page has an explicit null parent in SSR data.
      parent_id: null,
      // oxlint-disable-next-line unicorn/no-null -- Workspace pages expose a null project ID in SSR data.
      project_id: null,
      revisionId: 'rev',
      slug: 'guide',
      // oxlint-disable-next-line unicorn/no-null -- Wiki DTOs encode missing frontmatter status with null.
      status: null,
      tags: [],
      title: 'Guide',
      // oxlint-disable-next-line unicorn/no-null -- Wiki DTOs encode missing frontmatter type with null.
      type: null,
      updated_at: 1,
      // oxlint-disable-next-line unicorn/no-null -- The SSR page has never been verified.
      verified_at: null,
      // oxlint-disable-next-line unicorn/no-null -- The SSR page has no verifier before verification.
      verified_by: null,
      // oxlint-disable-next-line unicorn/no-null -- The SSR page has no configured verification interval.
      verify_interval: null,
    },
    projectId: '',
    projects: [],
    publicViewer: false,
    revisions: [],
    searchQuery: '',
    searchResults: [],
    slug: 'guide',
    stalePages: [],
    templates: [],
    tree: [],
    workspaceSlug: 'team',
  }
}
export const seedRecoverableDraft = function seedRecoverableDraft(): WikiSeed {
  return { ...seed(), draft: { baseRevisionId: 'rev', content: 'Recover me', title: 'Saved', updatedAt: 2 } }
}
export const searchResult = function searchResult(): WikiSeed['searchResults'][number] {
  return {
    // oxlint-disable-next-line unicorn/no-null -- Wiki search results expose explicit null when there is no excerpt.
    excerpt: null,
    // oxlint-disable-next-line unicorn/no-null -- Wiki DTOs expose null freshness when no verification schedule applies.
    freshness: null,
    id: 'result',
    // oxlint-disable-next-line unicorn/no-null -- Workspace pages expose a null project ID in SSR data.
    project_id: null,
    slug: 'result',
    // oxlint-disable-next-line unicorn/no-null -- Wiki DTOs encode missing frontmatter status with null.
    status: null,
    tags: [],
    title: 'Server search result',
    // oxlint-disable-next-line unicorn/no-null -- Wiki DTOs encode missing frontmatter type with null.
    type: null,
  }
}

const debounceWindowMs = 1100
export const debounce = async function debounce(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(debounceWindowMs)
  })
}
export const timers = function timers(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
}

export const flushWikiEvent = async (dispatch: () => void): Promise<void> => {
  await act(async () => {
    dispatch()
    await Promise.resolve()
  })
}
