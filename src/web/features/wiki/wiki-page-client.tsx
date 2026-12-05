'use client'

import { useForm, useSelector } from '@tanstack/react-form'
import { Iterable, Schema } from 'effect'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import type { SelectOption } from '@/components/ui/select.tsx'

import { FilterFields, SearchFields } from './form-schemas.ts'
import { navigateFeature } from './navigation.ts'
import { stripFrontmatter } from './render-markdown.ts'
import type { WikiRevision } from './revisions-history.tsx'
import { wikiHref } from './wiki-href.ts'
import { WikiMainContent } from './wiki-page-article.tsx'
import type { FlatEntry, WikiArticle } from './wiki-page-article.tsx'
import { useCreatePageForm } from './wiki-page-creation-state.ts'
import type { WikiCreateForm } from './wiki-page-creation-state.ts'
import type { WikiPageCreation } from './wiki-page-creation.tsx'
import { useTableOfContents, useWikiPageData } from './wiki-page-data.ts'
import type { WikiPageLoadState } from './wiki-page-data.ts'
import { useWikiEditing } from './wiki-page-editing.ts'
import type { WikiEditingState } from './wiki-page-editing.ts'
import type { SearchResult, TemplateOption, TreeNode, WikiSeed } from './wiki-page-model.ts'
import {
  createWikiActions,
  useMovePage,
  useWikiAttachments,
  useWikiRestore,
  useWikiVerify,
} from './wiki-page-operations.ts'
import type { WikiActions, WikiAttachmentState, WikiMoveState } from './wiki-page-operations.ts'
import { useHashScroll, useRenderedPageMarkdown } from './wiki-page-reading.ts'
import { WikiPageShell } from './wiki-page-shell.tsx'
import type { WikiFilterState, WikiStalePagesState } from './wiki-page-shell.tsx'
import { SeedContext, useWikiSeed } from './wiki-seed-context.ts'
import { UndoToastView } from './wiki-undo-toast.tsx'
import type { UndoToast } from './wiki-undo-toast.tsx'

const EXCERPT_START = 0
const MIN_TOC_ENTRIES = 3

export type { DraftStatus, ServerDraft, WikiPageData, WikiSeed } from './wiki-page-model.ts'

const WIKI_TYPE_FILTER_OPTIONS: SelectOption[] = [
  { label: 'All types', value: '' },
  { label: 'Runbook', value: 'runbook' },
  { label: 'ADR', value: 'adr' },
  { label: 'Spec', value: 'spec' },
  { label: 'Note', value: 'note' },
]

const WIKI_WELL_KNOWN_TYPES = new Set(WIKI_TYPE_FILTER_OPTIONS.map((option) => option.value).filter(Boolean))

/*
 * PROJ-514: frontmatter `type` is freeform (PROJ-513) — merge in any other distinct
 * types actually present in the workspace so pages using e.g. `type: whitepaper` stay
 * discoverable, without losing the well-known values' friendly labels/ordering. Dedupe
 * case-insensitively (frontmatter `type` is never case-normalized) so e.g. `Runbook`
 * doesn't produce a second, visually-indistinguishable entry alongside the well-known
 * lowercase `runbook`.
 */
const buildTypeFilterOptions = function buildTypeFilterOptions(discoveredTypes: Readonly<string[]>): SelectOption[] {
  const seen = new Set(globalThis.Array.from(WIKI_WELL_KNOWN_TYPES).map((wikiType) => wikiType.toLowerCase()))
  const extras: string[] = []
  Iterable.forEach(discoveredTypes, (wikiType) => {
    if (!wikiType) {
      return
    }
    const key = wikiType.toLowerCase()
    if (seen.has(key)) {
      return
    }
    seen.add(key)
    extras.push(wikiType)
  })
  extras.sort((left, right) => left.localeCompare(right))
  return [...WIKI_TYPE_FILTER_OPTIONS, ...extras.map((wikiType) => ({ label: wikiType, value: wikiType }))]
}

interface Props {
  workspaceSlug?: string
  projectId?: string
  slug?: string
}

/*
 * PROJ-514: walks the tree already fetched by useWikiTree to discover distinct `type`
 * values for the sidebar filter dropdown, instead of issuing a second unfiltered fetch.
 */
const collectTreeTypes = function collectTreeTypes(nodes: Readonly<TreeNode[]>): string[] {
  const types: string[] = []
  Iterable.forEach(nodes, (node) => {
    if (isNonEmptyText(node.type)) {
      types.push(node.type)
    }
    types.push(...collectTreeTypes(node.children))
  })
  return types
}

const flattenTree = function flattenTree(nodes: Readonly<TreeNode[]>, parentId?: string): Record<string, FlatEntry> {
  const map: Record<string, FlatEntry> = {}
  Iterable.forEach(nodes, (node) => {
    const mapKey = node.id
    const { id, slug, title } = node
    map[mapKey] = { id, parentId, slug, title }
    const childMap = flattenTree(node.children, node.id)
    Iterable.forEach(Object.entries(childMap), ([childId, child]) => {
      map[childId] = child
    })
  })
  return map
}

const getBreadcrumbs = function getBreadcrumbs(pageId: string, map: Record<string, FlatEntry>): FlatEntry[] {
  const crumbs: FlatEntry[] = []
  // oxlint-disable-next-line rules/no-let -- The traversal advances through parents while checking for cycles.
  let cur: FlatEntry | undefined = map[pageId]
  const seen = new Set<string>()
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    crumbs.unshift(cur)
    cur = isNonEmptyText(cur.parentId) ? map[cur.parentId] : undefined
  }
  return crumbs
}
const useWikiTemplates = function useWikiTemplates(_workspaceSlug: string | undefined): TemplateOption[] {
  return useWikiSeed().templates
}

const useWikiUrlState = function useWikiUrlState(_slugProp: string | undefined): {
  slug: string
  setSlug: React.Dispatch<React.SetStateAction<string>>
} {
  const seed = useWikiSeed()
  const [slug, setSlug] = useState(seed.slug)
  const [previousSlug, setPreviousSlug] = useState(seed.slug)
  if (seed.slug !== previousSlug) {
    setPreviousSlug(seed.slug)
    setSlug(seed.slug)
  }
  return { slug, setSlug }
}
const useWikiScope = function useWikiScope(
  _workspaceSlug: string | undefined,
  _projectIdProp: string | undefined,
): string {
  return useWikiSeed().projectId
}

const useWikiTree = function useWikiTree(
  _workspaceSlug: string | undefined,
  _projectId: string | undefined,
): { pageTree: TreeNode[]; pageMap: Record<string, FlatEntry>; treeLoading: boolean } {
  const seed = useWikiSeed()
  const pageTree = seed.tree
  const pageMap = useMemo(() => flattenTree(pageTree), [pageTree])
  return { pageTree, pageMap, treeLoading: false }
}

// Preserve the original collapsible maintenance queue, seeded with request-owned stale-page DTOs.
const useWikiStalePages = function useWikiStalePages(
  _workspaceSlug: string | undefined,
  _projectId: string | undefined,
): WikiStalePagesState {
  const seed = useWikiSeed()
  const [staleOpen, setStaleOpen] = useState(false)
  return { staleOpen, handleToggleStale: setStaleOpen, stalePages: seed.stalePages, staleLoading: false }
}

/*
 * PROJ-488: type/status/tags filters shared between the sidebar's filtered browse view
 * (no search query — a flat list from listWikiPages) and text search below (combined
 * with the FTS query via search_wiki's own type/status/tags params).
 */
const useWikiFilters = function useWikiFilters(
  _workspaceSlug: string | undefined,
  _projectId: string | undefined,
  pageTree: Readonly<TreeNode[]>,
): WikiFilterState {
  const seed = useWikiSeed()
  const filterForm = useForm({
    defaultValues: { type: seed.filterType, status: seed.filterStatus, tags: seed.filterTags },
    validators: { onChange: Schema.toStandardSchemaV1(FilterFields) },
  })
  const {
    type: filterType,
    status: filterStatus,
    tags: filterTags,
  } = useSelector(filterForm.store, (state) => state.values)
  useEffect(() => {
    filterForm.reset({ type: seed.filterType, status: seed.filterStatus, tags: seed.filterTags })
  }, [filterForm, seed.filterType, seed.filterStatus, seed.filterTags])
  const typeOptions = useMemo(() => buildTypeFilterOptions(collectTreeTypes(pageTree)), [pageTree])
  return {
    filterType,
    handleFilterTypeChange: (value: string) => {
      filterForm.setFieldValue('type', value)
    },
    filterStatus,
    handleFilterStatusChange: (value: string) => {
      filterForm.setFieldValue('status', value)
    },
    filterTags,
    handleFilterTagsChange: (value: string) => {
      filterForm.setFieldValue('tags', value)
    },
    filteredResults: seed.filteredPages,
    filteredLoading: false,
    hasActiveFilters: Boolean(seed.filterType || seed.filterStatus || seed.filterTags.trim()),
    typeOptions,
  }
}

const useWikiSearch = function useWikiSearch(
  _workspaceSlug: string | undefined,
  _projectId: string | undefined,
  _filters: Readonly<{ filterType: string; filterStatus: string; filterTags: string }>,
): {
  searchQuery: string
  setSearchQuery: (value: string) => void
  searchResults: SearchResult[]
  searchLoading: boolean
} {
  const seed = useWikiSeed()
  const searchForm = useForm({
    defaultValues: { query: seed.searchQuery },
    validators: { onChange: Schema.toStandardSchemaV1(SearchFields) },
  })
  const searchQuery = useSelector(searchForm.store, (state) => state.values.query)
  useEffect(() => {
    searchForm.reset({ query: seed.searchQuery })
  }, [searchForm, seed.searchQuery])
  return {
    searchQuery,
    setSearchQuery: (value: string) => {
      searchForm.setFieldValue('query', value)
    },
    searchResults: seed.searchResults,
    searchLoading: false,
  }
}

const excerptOf = function excerptOf(content: string, maxLength = 200): string {
  // PROJ-488: never let a page's frontmatter YAML become its og:description.
  const plain = stripFrontmatter(content)
    .replaceAll(/```[\s\S]*?```/gu, ' ')
    .replaceAll(/[#*_>`[\]()!-]/gu, ' ')
    .replaceAll(/\s+/gu, ' ')
    .trim()
  return plain.length > maxLength ? `${plain.slice(EXCERPT_START, maxLength).trimEnd()}…` : plain
}

interface WikiPagePresentation {
  latestRevision: WikiRevision | undefined
  breadcrumbs: FlatEntry[]
  showToc: boolean
  createParentTitle: string | undefined
  moveOptions: SelectOption[]
}

const deriveWikiPageState = function deriveWikiPageState({
  pageData,
  pageMap,
  wikiPages,
  editState,
  createForm,
  toc,
}: WikiPageState): WikiPagePresentation {
  const { latestRevision } = pageData
  // Breadcrumbs for current page (PROJ-114)
  const breadcrumbs = pageData.page ? getBreadcrumbs(pageData.page.id, pageMap) : []
  // ToC sidebar (PROJ-113) — only when viewing page, ≥3 headings
  const showToc = !editState.editing && !createForm.creating && toc.length >= MIN_TOC_ENTRIES
  const createParentTitle = isNonEmptyText(createForm.createParentId)
    ? pageMap[createForm.createParentId]?.title
    : undefined
  const moveOptions: SelectOption[] = [
    { label: 'No parent (root)', value: '' },
    ...wikiPages
      .filter((candidatePage) => candidatePage.id !== pageData.page?.id)
      .map(({ id: value, title: label }) => ({ label, value })),
  ]
  return { latestRevision, breadcrumbs, showToc, createParentTitle, moveOptions }
}

interface WikiPageState
  extends
    ReturnType<typeof useWikiUrlState>,
    ReturnType<typeof useWikiTree>,
    ReturnType<typeof useWikiSearch>,
    ReturnType<typeof useTableOfContents> {
  projectId: string
  filters: WikiFilterState
  stale: WikiStalePagesState
  pageData: WikiPageLoadState
  wikiPages: FlatEntry[]
  renderedHtml: string
  attach: WikiAttachmentState
  editState: WikiEditingState
  createForm: WikiCreateForm
  wikiTemplates: TemplateOption[]
  move: WikiMoveState
  verify: ReturnType<typeof useWikiVerify>
  restoreState: ReturnType<typeof useWikiRestore>
  undoToast: UndoToast | undefined
  setUndoToast: React.Dispatch<React.SetStateAction<UndoToast | undefined>>
}

const useWikiPageState = function useWikiPageState(
  workspaceSlug: string | undefined,
  projectIdProp: string | undefined,
  slugProp: string | undefined,
): WikiPageState {
  const { slug, setSlug } = useWikiUrlState(slugProp)
  const projectId = useWikiScope(workspaceSlug, projectIdProp)
  // PROJ-807: the "moved to trash" Undo toast shown after a delete.
  const [undoToast, setUndoToast] = useState<UndoToast>()
  const { pageTree, pageMap, treeLoading } = useWikiTree(workspaceSlug, projectId)
  const filters = useWikiFilters(workspaceSlug, projectId, pageTree)
  const stale = useWikiStalePages(workspaceSlug, projectId)
  const { searchQuery, setSearchQuery, searchResults, searchLoading } = useWikiSearch(workspaceSlug, projectId, {
    filterType: filters.filterType,
    filterStatus: filters.filterStatus,
    filterTags: filters.filterTags,
  })

  // Keep the title map stable for local preview options.
  const wikiPages = useMemo(() => Object.values(pageMap), [pageMap])

  const pageData = useWikiPageData(workspaceSlug, slug)

  const renderedMarkdown = useRenderedPageMarkdown(pageData.page?.content, wikiPages)
  const { toc, activeHeadingId } = useTableOfContents(pageData.contentMount, renderedMarkdown)
  useHashScroll(toc, pageData.contentRef, pageData.page?.slug)
  const attach = useWikiAttachments(workspaceSlug, pageData.page)
  const editState = useWikiEditing(workspaceSlug, pageData.page, pageData.latestRevision?.id)
  const createForm = useCreatePageForm(workspaceSlug, projectId)
  const wikiTemplates = useWikiTemplates(workspaceSlug)
  const move = useMovePage(workspaceSlug, pageData.page)
  const verify = useWikiVerify(workspaceSlug, pageData.page)
  const restoreState = useWikiRestore(workspaceSlug, pageData, editState.editing)

  return {
    slug,
    setSlug,
    projectId,
    pageTree,
    pageMap,
    treeLoading,
    filters,
    stale,
    searchQuery,
    setSearchQuery,
    searchResults,
    searchLoading,
    pageData,
    wikiPages,
    renderedHtml: renderedMarkdown.html,
    toc,
    activeHeadingId,
    attach,
    editState,
    createForm,
    wikiTemplates,
    move,
    verify,
    restoreState,
    undoToast,
    setUndoToast,
  }
}

interface WikiPageModels {
  navigateTo: WikiActions['navigateTo']
  startCreate: WikiActions['startCreate']
  creation: WikiPageCreation
  article: WikiArticle
}

const buildWikiArticle = ({
  state,
  presentation,
  actions,
  workspaceSlug,
  startEdit,
}: {
  state: WikiPageState
  presentation: WikiPagePresentation
  actions: WikiActions
  workspaceSlug: string | undefined
  startEdit: () => void
}): WikiArticle => {
  const { pageData, renderedHtml, toc, activeHeadingId, attach, editState, move, verify, restoreState } = state
  const { latestRevision, breadcrumbs, showToc, moveOptions } = presentation
  const { navigateTo, startCreate, deletePage } = actions
  return {
    header: {
      breadcrumbs,
      handleNavigate: navigateTo,
      showToc,
      toc,
      activeHeadingId,
      editing: editState.editing,
      editTitle: editState.editTitle,
      handleEditTitleChange: editState.setEditTitle,
      saving: editState.saving,
      handleSave: editState.save,
      handleCancelEdit: editState.cancelEdit,
      handleStartEdit: startEdit,
      handleStartCreateChild: startCreate,
      handleDelete: asyncEventHandler(deletePage),
      handleVerify: asyncEventHandler(verify.verifyPage),
      verifying: verify.verifying,
      verifyError: verify.verifyError,
      latestRevision,
      saveError: editState.saveError,
      handleOverwriteWithMine: editState.overwriteWithMine && asyncEventHandler(editState.overwriteWithMine),
      draftBanner: editState.draftBanner,
      draftWarning: editState.draftWarning,
      handleRestoreDraft: editState.restoreDraft,
      handleDiscardDraft: asyncEventHandler(editState.discardDraft),
      workspaceSlug,
      moving: move.moving,
      moveOptions,
      moveTargetId: move.moveTargetId,
      moveSaving: move.moveSaving,
      moveError: move.moveError,
      handleStartMove: move.startMove,
      handleMoveTargetChange: move.setMoveTargetId,
      handleSubmitMove: asyncEventHandler(move.submitMove),
      handleCancelMove: move.cancelMove,
    },
    setContentRef: pageData.setContentRef,
    editContent: editState.editContent,
    handleEditContentChange: editState.setEditContent,
    renderedHtml,
    revisions: pageData.revisions,
    showHistory: pageData.showHistory,
    handleToggleHistory: () => {
      pageData.setShowHistory((isShown) => !isShown)
    },
    handleRestoreRevision: asyncEventHandler(restoreState.restore),
    restoringRevisionId: restoreState.restoringId,
    attachments: attach.attachments,
    uploadFormOpen: attach.uploadFormOpen,
    uploadError: attach.uploadError,
    handleToggleUploadForm: attach.setUploadFormOpen,
    handleCancelUpload: attach.cancelUpload,
    handleDeleteAttachment: asyncEventHandler(attach.deleteAttachment),
    handleUploadInlineImage: attach.uploadInlineImage,
  }
}

const useAssembledWikiPageProps = function useAssembledWikiPageProps(
  state: WikiPageState,
  workspaceSlug?: string,
): WikiPageModels {
  const seed = useWikiSeed()
  const { setSlug, pageData, editState, createForm, wikiTemplates, move, setUndoToast } = state

  const actions = createWikiActions({
    workspaceSlug,
    page: pageData.page,
    setSlug,
    setEditing: editState.setEditing,
    flushDraftNow: editState.flushDraftNow,
    markPageDeleted: pageData.markPageDeleted,
    rawStartCreate: createForm.startCreate,
    rawSubmitCreate: createForm.submitCreate,
    cancelMove: move.cancelMove,
    showUndoToast: setUndoToast,
    navigate: (path: string) => {
      navigateFeature(wikiHref(seed, path))
    },
  })

  const { navigateTo, startCreate, submitCreate } = actions
  const presentation = deriveWikiPageState(state)
  const { createParentTitle } = presentation

  const startEdit = function startEdit(): void {
    move.cancelMove()
    void editState.startEdit()
  }

  const creation: WikiPageCreation = {
    form: createForm,
    parentTitle: createParentTitle,
    templates: wikiTemplates,
    onSubmit: asyncEventHandler(submitCreate),
  }

  const article = buildWikiArticle({ state, presentation, actions, workspaceSlug, startEdit })

  return { navigateTo, startCreate, creation, article }
}

const WikiPageContent = ({ workspaceSlug, projectId: projectIdProp, slug: slugProp }: Props): JSX.Element => {
  const seed = useWikiSeed()
  const state = useWikiPageState(workspaceSlug, projectIdProp, slugProp)
  const {
    slug,
    projectId,
    pageTree,
    treeLoading,
    filters,
    stale,
    searchQuery,
    setSearchQuery,
    searchResults,
    searchLoading,
    pageData,
    undoToast,
    setUndoToast,
  } = state
  const { navigateTo, startCreate, creation, article } = useAssembledWikiPageProps(state, workspaceSlug)
  const dismissUndoToast = useCallback(() => {
    setUndoToast(undefined)
  }, [setUndoToast])

  return (
    <>
      <WikiPageShell
        workspaceSlug={workspaceSlug}
        projectId={projectId}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        searchResults={searchResults}
        searchLoading={searchLoading}
        treeLoading={treeLoading}
        pageTree={pageTree}
        slug={slug}
        onNavigate={navigateTo}
        onCreate={startCreate}
        filters={filters}
        stale={stale}
      >
        <WikiMainContent creation={creation} article={article} pageData={pageData} slug={slug} />
      </WikiPageShell>
      <UndoToastView toast={undoToast} onDismiss={dismissUndoToast} />
      {pageData.page && (
        <>
          <title>{`${pageData.page.title} - ${seed.brandName} Wiki`}</title>
          <meta property='og:title' content={pageData.page.title} />
          <meta property='og:description' content={excerptOf(pageData.page.content)} />
          <meta property='og:url' content={wikiHref(seed, `/wiki/${encodeURIComponent(pageData.page.slug)}`)} />
        </>
      )}
    </>
  )
}

export const WikiPageClient = ({ initial }: Readonly<{ initial: WikiSeed }>): JSX.Element => (
  <SeedContext.Provider value={initial}>
    <WikiPageContent
      key={`${initial.workspaceSlug}:${initial.projectId}:${initial.slug}:${initial.mode}`}
      workspaceSlug={initial.workspaceSlug}
      projectId={initial.projectId}
      slug={initial.slug}
    />
  </SeedContext.Provider>
)
