'use client'

import { useCallback } from 'react'
import type { JSX } from 'react'

import type { SelectOption } from '@/components/ui/select.tsx'

import type { SearchResult, TreeNode, WikiSeed } from './wiki-page-model.ts'
import { useIsMobileViewport, useWikiSidebarDrawer } from './wiki-sidebar-drawer.ts'
import { WikiSidebar } from './wiki-sidebar.tsx'

export interface WikiStalePagesState {
  staleOpen: boolean
  handleToggleStale: React.Dispatch<React.SetStateAction<boolean>>
  stalePages: WikiSeed['stalePages']
  staleLoading: boolean
}

export interface WikiFilterState {
  filterType: string
  handleFilterTypeChange: (value: string) => void
  filterStatus: string
  handleFilterStatusChange: (value: string) => void
  filterTags: string
  handleFilterTagsChange: (value: string) => void
  filteredResults: WikiSeed['filteredPages']
  filteredLoading: boolean
  hasActiveFilters: boolean
  typeOptions: SelectOption[]
}

const WIKI_PAGE_STYLES = `
	.wiki-link-broken {
		color: var(--text-muted);
		text-decoration: underline;
		text-decoration-style: dashed;
		text-underline-offset: 2px;
	}
	.wiki-link-broken a {
		font-size: 0.8em;
		margin-left: 0.2em;
		color: var(--text-muted);
		text-decoration: none;
		border: 1px solid var(--border);
		border-radius: 3px;
		padding: 0 3px;
	}
	.wiki-link-broken a:hover {
		color: var(--accent);
		border-color: var(--accent);
	}
	.prose pre.mermaid {
		display: flex;
		justify-content: center;
		background: none;
		padding: 0;
	}
	.prose pre.mermaid svg {
		max-width: 100%;
		width: auto;
		height: auto;
	}
	/* PROJ-612: renderMdWithWikilinks (markdown.ts) wraps every rendered <table> in
	 * a .table-scroll div (PROJ-605), but this page never defined the scroll rule
	 * for it — unlike IssueDetailParts.tsx and share/view.astro, a wide table here
	 * had no horizontal scroll boundary at all. */
	.prose .table-scroll {
		overflow-x: auto;
	}
	@media (max-width: 640px) {
		.wiki-breadcrumb button {
			max-width: 8rem;
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}
	}

	/* PROJ-664: the page tree/filters sidebar becomes an off-canvas drawer below
	 * 640px instead of stacking full-width above the article — mirrors the
	 * app-wide sidebar drawer in Base.astro (hamburger + overlay + transform),
	 * scoped here to the wiki page tree only. The trigger button's presence is
	 * gated in JS (useIsMobileViewport), not CSS display:none — matchMedia is
	 * mockable in tests, but jsdom's own @media evaluation isn't. */
	.wiki-drawer-trigger {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		min-height: 44px;
		margin: 0.5rem 0.5rem 0;
		padding: 0.5rem 0.75rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--surface);
		color: var(--text-base);
		font-size: 0.875rem;
		cursor: pointer;
	}
	.wiki-drawer-overlay { display: none; }
	@media (max-width: 640px) {
		.wiki-sidebar {
			position: fixed;
			top: var(--topbar-height, 0px);
			left: 0;
			bottom: 0;
			width: min(82vw, 280px);
			max-width: 280px;
			transform: translateX(-100%);
			/* PROJ-806: translateX alone leaves the closed drawer keyboard/screen-reader
			   reachable (it's still in the layout, just off-screen) — visibility:hidden
			   (paired with the inert attribute set in JS below) takes it out of both. */
			visibility: hidden;
			/* Delay the switch to hidden until the slide-out has finished, or the drawer
			   vanishes instantly on close instead of sliding away. */
			transition: transform 0.22s ease, visibility 0s linear 0.22s;
			/* Keep the page-tree drawer and its shadow below the shell header (z40).
			   The app-wide Base UI Sheet remains a separate, full-height modal above it. */
			z-index: 31;
			box-shadow: none;
		}
		.wiki-sidebar.wiki-sidebar-open {
			transform: translateX(0);
			visibility: visible;
			/* …but become visible immediately on open, so the slide-in is seen. */
			transition: transform 0.22s ease, visibility 0s linear 0s;
			box-shadow: 0 0 40px rgba(0, 0, 0, 0.35);
		}
		.wiki-drawer-overlay {
			display: block;
			position: fixed;
			inset: var(--topbar-height, 0px) 0 0;
			background: rgba(0, 0, 0, 0.45);
			opacity: 0;
			pointer-events: none;
			transition: opacity 0.22s ease;
			z-index: 30;
		}
		.wiki-drawer-overlay.wiki-drawer-overlay-open {
			opacity: 1;
			pointer-events: auto;
		}
	}

	/* PROJ-664: action row no longer force-shrinks the title on mobile — the
	 * overflow menu keeps it to two buttons (Edit + ⋯), so it can wrap onto
	 * its own line instead of crushing the h1. */
	@media (max-width: 640px) {
		.wiki-page-header {
			flex-wrap: wrap;
		}
	}

	.page-action-menu-item {
		display: block;
		width: 100%;
		text-align: left;
		padding: 0.5rem 0.75rem;
		min-height: 44px;
		border: none;
		background: none;
		color: var(--text-base);
		font-size: 0.875rem;
		cursor: pointer;
		border-radius: 4px;
	}
	.page-action-menu-item:hover { background: var(--surface); }
	.page-action-menu-item-danger { color: var(--danger-text); }
`

const renderPageTreeIcon = (): JSX.Element => (
  <svg
    width='16'
    height='16'
    viewBox='0 0 24 24'
    fill='none'
    stroke='currentColor'
    strokeWidth='2'
    strokeLinecap='round'
    strokeLinejoin='round'
    aria-hidden='true'
  >
    <line x1='3' y1='6' x2='21' y2='6' />
    <line x1='3' y1='12' x2='21' y2='12' />
    <line x1='3' y1='18' x2='21' y2='18' />
  </svg>
)

export const WikiPageShell = (
  props: Readonly<{
    workspaceSlug: string | undefined
    projectId: string
    searchQuery: string
    onSearchQueryChange: (nextQuery: string) => void
    searchResults: SearchResult[]
    searchLoading: boolean
    treeLoading: boolean
    pageTree: TreeNode[]
    slug: string
    onNavigate: (slug: string) => void
    onCreate: () => void
    filters: WikiFilterState
    stale: WikiStalePagesState
    children: JSX.Element
  }>,
): JSX.Element => {
  const { close, open, setOpen, triggerRef, sidebarRef } = useWikiSidebarDrawer()
  const { onNavigate, onCreate } = props
  const toggleDrawer = useCallback((): void => {
    setOpen((currentlyOpen) => !currentlyOpen)
  }, [setOpen])
  const isMobile = useIsMobileViewport()
  /*
   * PROJ-664: picking a page or starting a create must close the drawer, or
   * tapping a page in the tree leaves the drawer covering the page just opened.
   */
  const navigateAndClose = useCallback(
    (slug: string) => {
      close()
      onNavigate(slug)
    },
    [close, onNavigate],
  )
  const createAndClose = useCallback(() => {
    close()
    onCreate()
  }, [close, onCreate])

  return (
    <div className='flex min-h-screen max-sm:flex-col'>
      <style>{WIKI_PAGE_STYLES}</style>
      {isMobile && (
        <button
          type='button'
          ref={triggerRef}
          className='wiki-drawer-trigger'
          aria-expanded={open}
          aria-controls='wiki-page-tree'
          onClick={toggleDrawer}
        >
          {renderPageTreeIcon()}
          Pages
        </button>
      )}
      <div
        className={`wiki-drawer-overlay ${open ? 'wiki-drawer-overlay-open' : ''}`}
        aria-hidden='true'
        onClick={close}
      />
      <WikiSidebar
        workspaceSlug={props.workspaceSlug}
        projectId={props.projectId}
        searchQuery={props.searchQuery}
        onSearchQueryChange={props.onSearchQueryChange}
        searchResults={props.searchResults}
        searchLoading={props.searchLoading}
        treeLoading={props.treeLoading}
        pageTree={props.pageTree}
        slug={props.slug}
        onNavigate={navigateAndClose}
        onCreate={createAndClose}
        filterType={props.filters.filterType}
        onFilterTypeChange={props.filters.handleFilterTypeChange}
        typeOptions={props.filters.typeOptions}
        filterStatus={props.filters.filterStatus}
        onFilterStatusChange={props.filters.handleFilterStatusChange}
        filterTags={props.filters.filterTags}
        onFilterTagsChange={props.filters.handleFilterTagsChange}
        hasActiveFilters={props.filters.hasActiveFilters}
        filteredResults={props.filters.filteredResults}
        filteredLoading={props.filters.filteredLoading}
        staleOpen={props.stale.staleOpen}
        onToggleStale={props.stale.handleToggleStale}
        stalePages={props.stale.stalePages}
        staleLoading={props.stale.staleLoading}
        drawerOpen={open}
        isMobile={isMobile}
        sidebarRef={sidebarRef}
      />

      <main className='flex-1 p-8 max-sm:p-4 min-w-0'>{props.children}</main>
    </div>
  )
}
