'use client'

import { useCallback } from 'react'
import type { JSX, RefObject } from 'react'

import { Button } from '@/components/ui/button.tsx'
import type { SelectOption } from '@/components/ui/select.tsx'

import { WikiFilterBar } from './wiki-filter-bar.tsx'
import { renderWikiPageList } from './wiki-page-list.tsx'
import type { SearchResult, StalePageItem, TreeNode, WikiListItem } from './wiki-page-model.ts'
import { ScopeControl } from './wiki-project-scope.tsx'
import { usePublicViewer, useWikiSeed } from './wiki-seed-context.ts'
import { StalePagesList } from './wiki-stale-pages.tsx'

interface WikiSidebarProps {
  workspaceSlug: string | undefined
  projectId: string
  searchQuery: string
  onSearchQueryChange: (value: string) => void
  searchResults: SearchResult[]
  searchLoading: boolean
  treeLoading: boolean
  pageTree: TreeNode[]
  slug: string
  onNavigate: (slug: string) => void
  onCreate: () => void
  filterType: string
  onFilterTypeChange: (type: string) => void
  typeOptions: SelectOption[]
  filterStatus: string
  onFilterStatusChange: (selectedStatus: string) => void
  filterTags: string
  onFilterTagsChange: (tags: string) => void
  hasActiveFilters: boolean
  filteredResults: WikiListItem[]
  filteredLoading: boolean
  staleOpen: boolean
  onToggleStale: (open: boolean) => void
  stalePages: StalePageItem[]
  staleLoading: boolean
  // PROJ-664: below 640px this aside becomes an off-canvas drawer (see
  // WikiPageShell) instead of stacking full-width in flow above the article.
  drawerOpen: boolean
  /*
   * PROJ-806: whether the drawer is acting as a drawer at all (mobile viewport) — on
   * desktop the sidebar is always in normal flow and must never be inert, even though
   * `drawerOpen` itself stays false there (it's only ever opened via the mobile trigger).
   */
  isMobile: boolean
  sidebarRef: RefObject<HTMLElement | null>
}

const renderWikiVerificationSection = ({
  staleOpen,
  stalePages,
  staleLoading,
  onNavigate,
  onToggle,
}: Pick<WikiSidebarProps, 'staleOpen' | 'onToggleStale' | 'stalePages' | 'staleLoading' | 'onNavigate'> & {
  onToggle: React.ReactEventHandler<HTMLDetailsElement>
}): JSX.Element => (
  <details className='mt-3 pt-3 border-t border-border' open={staleOpen} onToggle={onToggle}>
    <summary className='cursor-pointer text-[0.8rem] text-text-muted select-none'>Needs verification</summary>
    <div className='pt-2'>
      <StalePagesList loading={staleLoading} results={stalePages} onSelect={onNavigate} />
    </div>
  </details>
)

const SIDEBAR_BASE_CLASS = 'w-[240px] shrink-0 bg-surface border-r border-border p-4 overflow-y-auto wiki-sidebar'

const useWikiSearchSelection = function useWikiSearchSelection(
  onSearchQueryChange: WikiSidebarProps['onSearchQueryChange'],
  onNavigate: WikiSidebarProps['onNavigate'],
): (slug: string) => void {
  const onSelectSearchResult = useCallback(
    (selectedSlug: string): void => {
      onSearchQueryChange('')
      onNavigate(selectedSlug)
    },
    [onNavigate, onSearchQueryChange],
  )
  return onSelectSearchResult
}

// oxlint-disable-next-line eslint/max-lines-per-function -- One sidebar owns drawer accessibility, the URL form, search selection and verification controls.
export const WikiSidebar = ({
  workspaceSlug,
  projectId,
  searchQuery,
  onSearchQueryChange,
  searchResults,
  searchLoading,
  treeLoading,
  pageTree,
  slug,
  onNavigate,
  onCreate,
  filterType,
  onFilterTypeChange,
  typeOptions,
  filterStatus,
  onFilterStatusChange,
  filterTags,
  onFilterTagsChange,
  hasActiveFilters,
  filteredResults,
  filteredLoading,
  staleOpen,
  onToggleStale,
  stalePages,
  staleLoading,
  drawerOpen,
  isMobile,
  sidebarRef,
}: WikiSidebarProps): JSX.Element => {
  const asideClass = SIDEBAR_BASE_CLASS + (drawerOpen ? ' wiki-sidebar-open' : ' ')
  const seed = useWikiSeed()
  const isPublicViewer = usePublicViewer(workspaceSlug)
  const onSelectSearchResult = useWikiSearchSelection(onSearchQueryChange, onNavigate)
  const handleSearchChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      onSearchQueryChange(event.target.value)
    },
    [onSearchQueryChange],
  )
  const handleStaleToggle = useCallback(
    (event: React.SyntheticEvent<HTMLDetailsElement>): void => {
      onToggleStale(event.currentTarget.open)
    },
    [onToggleStale],
  )
  return (
    <aside
      id='wiki-page-tree'
      className={asideClass}
      aria-label='Wiki pages'
      ref={sidebarRef}
      inert={isMobile && !drawerOpen}
    >
      <ScopeControl projectId={projectId} />
      {!isPublicViewer && (
        // oxlint-disable-next-line react/forbid-component-props -- Button applies full width and mobile target size to the create control.
        <Button variant='primary' onClick={onCreate} className='w-full mb-4 max-sm:min-h-[44px]'>
          + New page
        </Button>
      )}
      <form method='get' action={seed.slug ? `/wiki/${encodeURIComponent(seed.slug)}` : '/wiki'}>
        <input type='hidden' name='workspace' value={seed.workspaceSlug} />
        {seed.projectId ? (
          <input type='hidden' name='projectId' value={seed.projectId} />
        ) : (
          <input type='hidden' name='scope' value='workspace' />
        )}
        <input
          type='search'
          name='q'
          maxLength={2000}
          value={searchQuery}
          onChange={handleSearchChange}
          placeholder='Search pages…'
          className='w-full px-3 py-[0.375rem] mb-3 border border-border rounded text-sm bg-bg text-text-base box-border'
          aria-label='Search wiki pages'
        />
        <WikiFilterBar
          filterType={filterType}
          onFilterTypeChange={onFilterTypeChange}
          typeOptions={typeOptions}
          filterStatus={filterStatus}
          onFilterStatusChange={onFilterStatusChange}
          filterTags={filterTags}
          onFilterTagsChange={onFilterTagsChange}
        />
        {/* oxlint-disable-next-line react/forbid-component-props -- Button applies the filter form's full-width layout to its submit control. */}
        <Button type='submit' variant='outline' size='sm' className='w-full mb-3'>
          Search / apply filters
        </Button>
      </form>
      {renderWikiPageList({
        filteredLoading,
        filteredResults,
        hasActiveFilters,
        onNavigate,
        onSelectSearchResult,
        pageTree,
        searchLoading,
        searchResults,
        searching: Boolean(seed.searchQuery.trim()),
        slug,
        treeLoading,
      })}
      {renderWikiVerificationSection({
        staleOpen,
        onToggleStale,
        stalePages,
        staleLoading,
        onNavigate,
        onToggle: handleStaleToggle,
      })}
    </aside>
  )
}
