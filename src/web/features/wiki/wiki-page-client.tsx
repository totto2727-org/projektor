'use client'

import { useForm, useSelector } from '@tanstack/react-form'
import { String, Iterable, Predicate, Schema } from 'effect'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX, RefObject } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { uploadInlineImage as uploadEditorImage } from '@/attachment-actions.ts'
import { unwrapResult } from '@/client/functions.ts'
import type { RenderedMarkdown } from '@/components/markdown/render.ts'
import type { SelectOption } from '@/components/ui/select.tsx'
import { formatTimestamp } from '@/features/timestamp.ts'

import {
  deleteWikiAttachment,
  moveWikiPage,
  restoreTrashedWikiPage,
  restoreWikiRevision,
  trashWikiPage,
  verifyWikiPage,
} from './actions.ts'
import type { Attachment } from './attachment-entry.tsx'
import { FilterFields, MoveFields, SearchFields } from './form-schemas.ts'
import { navigateFeature } from './navigation.ts'
import { stripFrontmatter } from './render-markdown.ts'
import type { WikiRevision } from './revisions-history.tsx'
import { wikiHref } from './wiki-href.ts'
import { WikiMainContent } from './wiki-page-article.tsx'
import type { FlatEntry, WikiArticle } from './wiki-page-article.tsx'
import { useCreatePageForm } from './wiki-page-creation-state.ts'
import type { WikiCreateForm } from './wiki-page-creation-state.ts'
import type { WikiPageCreation } from './wiki-page-creation.tsx'
import { isWikiSaveConflict, useWikiEditing } from './wiki-page-editing.ts'
import type { WikiEditingState } from './wiki-page-editing.ts'
import type { SearchResult, TemplateOption, TreeNode, WikiPageData, WikiSeed } from './wiki-page-model.ts'
import { useHashScroll, useRenderedPageMarkdown } from './wiki-page-reading.ts'
import { WikiPageShell } from './wiki-page-shell.tsx'
import type { WikiFilterState, WikiStalePagesState } from './wiki-page-shell.tsx'
import { SeedContext, useWikiSeed } from './wiki-seed-context.ts'
import { UndoToastView } from './wiki-undo-toast.tsx'
import type { UndoToast } from './wiki-undo-toast.tsx'

const LATEST_REVISION_INDEX = 0
const EXCERPT_START = 0
const MIN_TOC_ENTRIES = 3

export type { DraftStatus, ServerDraft, WikiPageData, WikiSeed } from './wiki-page-model.ts'

const undeleteWikiPage = async function undeleteWikiPage(
  id: string,
  workspaceSlug?: string,
): Promise<{ slug: string }> {
  return unwrapResult(await restoreTrashedWikiPage({ pageId: id, workspaceSlug }))
}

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

interface ContentMount {
  contentRef: RefObject<HTMLDivElement | null>
}

interface WikiPageLoadState {
  page: WikiSeed['page']
  markPageDeleted: () => void
  loading: boolean
  error: string | undefined
  revisions: WikiSeed['revisions']
  latestRevision: WikiRevision | undefined
  showHistory: boolean
  setShowHistory: React.Dispatch<React.SetStateAction<boolean>>
  contentRef: RefObject<HTMLDivElement | null>
  setContentRef: (node: HTMLDivElement | null) => void
  contentMount: ContentMount
}

const useWikiPageData = function useWikiPageData(_workspaceSlug: string | undefined, _slug: string): WikiPageLoadState {
  const seed = useWikiSeed()
  const [deletedPageId, setDeletedPageId] = useState<string>()
  const [previousPage, setPreviousPage] = useState(seed.page)
  if (previousPage !== seed.page) {
    setPreviousPage(seed.page)
    if (seed.page) {
      setDeletedPageId(undefined)
    }
  }
  const page = seed.page?.id === deletedPageId && Predicate.isNotNullish(deletedPageId) ? null : seed.page
  const markPageDeleted = (): void => {
    setDeletedPageId(seed.page?.id)
  }
  const loading = false
  const error = seed.slug && !seed.page ? '404' : undefined
  const { revisions } = seed
  const latestRevision = revisions.at(LATEST_REVISION_INDEX)
  const [showHistory, setShowHistory] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  // PROJ-803: each attachment renews heading observation, even if it reuses the same div.
  // The stable ref exposes the committed node to the observer and hash scrolling in the same commit.
  const [contentMount, setContentMount] = useState<ContentMount>(() => ({ contentRef }))
  const setContentRef = useCallback((node: HTMLDivElement | null) => {
    contentRef.current = node
    if (node) {
      setContentMount({ contentRef })
    }
  }, [])

  return {
    page,
    markPageDeleted,
    loading,
    error,
    revisions,
    latestRevision,
    showHistory,
    setShowHistory,
    contentRef,
    setContentRef,
    contentMount,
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

const useTableOfContents = function useTableOfContents(
  contentMount: ContentMount,
  rendered: RenderedMarkdown,
): { toc: RenderedMarkdown['toc'][number][]; activeHeadingId: string } {
  const toc = useMemo(() => [...rendered.toc], [rendered])
  const [activeHeadingId, setActiveHeadingId] = useState('')

  // PROJ-113: IntersectionObserver for active heading
  useEffect((): (() => void) | undefined => {
    if (toc.length < MIN_TOC_ENTRIES || Predicate.isNullish(globalThis.IntersectionObserver)) {
      return undefined
    }
    const container = contentMount.contentRef.current
    if (!container) {
      return undefined
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const firstVisible = entries.find((entry) => entry.isIntersecting)
        if (firstVisible) {
          setActiveHeadingId(firstVisible.target.id)
        }
      },
      { rootMargin: '-10% 0% -70% 0%', threshold: 0 },
    )
    const headings = container.querySelectorAll('h1[id], h2[id], h3[id]')
    headings.forEach((element) => {
      observer.observe(element)
    })
    return () => {
      observer.disconnect()
    }
  }, [toc, contentMount])

  return { toc, activeHeadingId }
}

interface WikiAttachmentState {
  attachments: WikiSeed['attachments']
  uploadFormOpen: boolean
  setUploadFormOpen: React.Dispatch<React.SetStateAction<boolean>>
  uploadError: string | undefined
  cancelUpload: () => void
  deleteAttachment: (attachmentId: string) => Promise<void>
  uploadInlineImage: (file: File) => Promise<string | null>
}

const useWikiAttachments = function useWikiAttachments(
  workspaceSlug: string | undefined,
  page: WikiPageData | null,
): WikiAttachmentState {
  const seed = useWikiSeed()
  const [uploadFormOpen, setUploadFormOpen] = useState(false)
  const [uploadError, setUploadError] = useState<string>()
  const [inlineAttachments, setInlineAttachments] = useState<Attachment[]>([])
  const attachments = [
    ...seed.attachments,
    ...inlineAttachments.filter((file) => !seed.attachments.some((current) => current.id === file.id)),
  ]
  const cancelUpload = function cancelUpload(): void {
    setUploadFormOpen(false)
    setUploadError(undefined)
  }
  const deleteAttachment = async function deleteAttachment(attachmentId: string): Promise<void> {
    if (!page) {
      return
    }
    setUploadError(undefined)
    try {
      unwrapResult(await deleteWikiAttachment({ workspaceSlug, attachmentId }))
      setInlineAttachments((files) => files.filter((file) => file.id !== attachmentId))
    } catch (error) {
      setUploadFormOpen(true)
      setUploadError(`Couldn't delete attachment: ${globalThis.String(error)}`)
    }
  }
  const uploadInlineImage = async function uploadInlineImage(file: File): Promise<string | null> {
    if (!page || Predicate.isNullish(workspaceSlug) || String.isEmpty(workspaceSlug)) {
      return null
    }
    try {
      // A named ServerFn preserves the draft/cursor while retaining Effront's request-body limit.
      const uploaded = unwrapResult(
        await uploadEditorImage({
          file,
          workspaceSlug,
          entityType: 'wiki_page',
          entityId: page.id,
        }),
      )
      setInlineAttachments((files) => [...files, { ...uploaded, createdAt: currentEpochSeconds() }])
      return `/api/files/${encodeURIComponent(uploaded.id)}?workspace=${encodeURIComponent(workspaceSlug)}`
    } catch (error) {
      setUploadError(globalThis.String(error))
      return null
    }
  }
  return {
    attachments,
    uploadFormOpen,
    setUploadFormOpen,
    uploadError,
    cancelUpload,
    deleteAttachment,
    uploadInlineImage,
  }
}

/*
 * PROJ-492 (R10): one-click restore is a client-side convenience — it reads the old
 * revision's content, then resubmits it through the SAME update_wiki_page write path as
 * a normal edit (baseRevisionId + summary), so it gets ordinary optimistic-locking/
 * frontmatter/FTS/link-reindex treatment for free and creates a new revision rather than
 * rewriting history. No dedicated restore endpoint.
 */
const useWikiRestore = function useWikiRestore(
  workspaceSlug: string | undefined,
  { page, latestRevision }: WikiPageLoadState,
  editing: boolean,
): { restoringId: string | undefined; restore: (revision: WikiRevision) => Promise<void> } {
  const [restoringId, setRestoringId] = useState<string>()

  const restore = async function restore(revision: WikiRevision): Promise<void> {
    if (!page) {
      return
    }
    // PROJ-808: guard the disabled Restore action too. A mid-edit restore races the editor's save on the same revision.
    if (editing) {
      return
    }
    const when = formatTimestamp(revision.created_at)
    if (
      // oxlint-disable-next-line no-alert -- Wait for approval before creating a revision from the selected history entry.
      !globalThis.confirm(
        `Restore this page to the version from ${when}? This creates a new revision — no history is lost.`,
      )
    ) {
      return
    }
    setRestoringId(revision.id)
    try {
      unwrapResult(
        await restoreWikiRevision({
          workspaceSlug,
          slug: page.slug,
          revisionId: revision.id,
          baseRevisionId: latestRevision?.id ?? null,
        }),
      )
    } catch (caughtError) {
      if (isWikiSaveConflict(caughtError)) {
        // oxlint-disable-next-line no-alert -- Tell the editor to reload the conflicting revision before attempting another restore.
        alert('This page was changed by someone else since you loaded it. Reload the page before restoring.')
      } else {
        // oxlint-disable-next-line no-alert -- Show the failed restore before the history row accepts another attempt.
        alert(`Restore failed: ${globalThis.String(caughtError)}`)
      }
    }
    setRestoringId(undefined)
  }

  return { restoringId, restore }
}

interface WikiMoveState {
  moving: boolean
  moveTargetId: string
  setMoveTargetId: (value: string) => void
  moveSaving: boolean
  moveError: string | undefined
  startMove: () => void
  cancelMove: () => void
  submitMove: () => Promise<void>
}

/*
 * PROJ-237: re-parent a page from the page menu. Backend validation (cycle guard,
 * workspace scoping) already exists on PUT /api/wiki/:slug — this is UI-only.
 */
const useMovePage = function useMovePage(workspaceSlug: string | undefined, page: WikiPageData | null): WikiMoveState {
  const [moving, setMoving] = useState(false)
  const moveForm = useForm({
    defaultValues: { parentId: '' },
    validators: { onChange: Schema.toStandardSchemaV1(MoveFields) },
  })
  const moveTargetId = useSelector(moveForm.store, (state) => state.values.parentId)
  const setMoveTargetId = (value: string): void => {
    moveForm.setFieldValue('parentId', value)
  }
  const [moveSaving, setMoveSaving] = useState(false)
  const [moveError, setMoveError] = useState<string>()

  const startMove = function startMove(): void {
    if (!page) {
      return
    }
    setMoveTargetId(page.parent_id ?? '')
    setMoveError(undefined)
    setMoving(true)
  }

  const cancelMove = function cancelMove(): void {
    setMoving(false)
    setMoveError(undefined)
  }

  const submitMove = async function submitMove(): Promise<void> {
    if (!page) {
      return
    }
    setMoveSaving(true)
    setMoveError(undefined)
    try {
      unwrapResult(await moveWikiPage({ workspaceSlug, slug: page.slug, parentId: moveTargetId || null }))
      setMoving(false)
    } catch (caughtError) {
      setMoveError(`Move failed: ${globalThis.String(caughtError)}`)
    }
    setMoveSaving(false)
  }

  return {
    moving,
    moveTargetId,
    setMoveTargetId,
    moveSaving,
    moveError,
    startMove,
    cancelMove,
    submitMove,
  }
}

/*
 * PROJ-489 (R7): stamps verified_at/verified_by (server resolves the CALLING user's
 * identity — nothing to pass here) and refetches the page so the header reflects the
 * new freshness state immediately.
 */
const useWikiVerify = function useWikiVerify(
  workspaceSlug: string | undefined,
  page: WikiPageData | null,
): { verifying: boolean; verifyError: string | undefined; verifyPage: () => Promise<void> } {
  const [verifying, setVerifying] = useState(false)
  const [verifyError, setVerifyError] = useState<string>()

  const verifyPage = async function verifyPage(): Promise<void> {
    if (!page) {
      return
    }
    setVerifying(true)
    setVerifyError(undefined)
    try {
      unwrapResult(await verifyWikiPage({ workspaceSlug, slug: page.slug }))
    } catch (caughtError) {
      setVerifyError(`Verify failed: ${globalThis.String(caughtError)}`)
    }
    setVerifying(false)
  }

  return { verifying, verifyError, verifyPage }
}

interface WikiActions {
  navigateTo: (slug: string) => void
  startCreate: (parentId?: string | null) => void
  submitCreate: () => Promise<void>
  deletePage: () => Promise<void>
}

const createWikiActions = function createWikiActions(
  args: Readonly<{
    workspaceSlug: string | undefined
    page: WikiPageData | null
    setSlug: (nextSlug: string) => void
    setEditing: (isEditing: boolean) => void
    flushDraftNow: () => void
    markPageDeleted: () => void
    rawStartCreate: (parentId?: string | null) => void
    rawSubmitCreate: () => Promise<string | undefined>
    cancelMove: () => void
    /*
     * PROJ-807: shown after a successful delete, with an Undo action that calls the
     * existing trash-undelete endpoint. null dismisses whatever toast is showing.
     */
    showUndoToast: (toast: UndoToast) => void
    navigate: (path: string) => void
  }>,
): WikiActions {
  const { workspaceSlug, page, setSlug, setEditing, markPageDeleted, showUndoToast } = args

  const navigateTo = function navigateTo(slug: string): void {
    args.flushDraftNow()
    args.navigate(slug ? `/wiki/${encodeURIComponent(slug)}` : '/wiki')
  }

  const startCreate = function startCreate(parentId?: string | null): void {
    setEditing(false)
    args.cancelMove()
    args.rawStartCreate(parentId)
  }

  const submitCreate = async function submitCreate(): Promise<void> {
    const createdSlug = await args.rawSubmitCreate()
    if (Predicate.isNotNullish(createdSlug) && String.isNonEmpty(createdSlug)) {
      navigateTo(createdSlug)
    }
  }

  const deletePage = async function deletePage(): Promise<void> {
    if (!page) {
      return
    }
    /*
     * PROJ-807: the backend soft-deletes into a 30-day trash (undeleteWikiPage) —
     * this used to claim the opposite.
     */
    if (
      // oxlint-disable-next-line no-alert -- Let the user cancel before moving the page and its children to trash.
      !globalThis.confirm(
        `Delete "${page.title}"? The page (and any children) will move to trash for 30 days. You can undo this right after, or restore it from the trash later.`,
      )
    ) {
      return
    }
    const deletedPage = page
    try {
      /* The cascade=true option trashes the children together with the page under one
       * trash_batch_id — which is what the dialog promises, and what lets Undo bring
       * the whole subtree back. Without it the API re-parents the children one level
       * up instead, and undelete could only restore the page on its own. */
      unwrapResult(await trashWikiPage({ workspaceSlug, slug: page.slug }))
      markPageDeleted()
      setSlug('')

      showUndoToast({
        id: crypto.randomUUID(),
        message: `"${deletedPage.title}" moved to trash.`,
        undo: async () => {
          const restored = await undeleteWikiPage(deletedPage.id, workspaceSlug)
          return restored.slug
        },
        afterUndo: (restoredSlug) => {
          navigateTo(restoredSlug || deletedPage.slug)
        },
      })
    } catch (caughtError) {
      // oxlint-disable-next-line no-alert -- Report the failed trash request while the original page is still visible.
      alert(`Delete failed: ${globalThis.String(caughtError)}`)
    }
  }

  return { navigateTo, startCreate, submitCreate, deletePage }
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
  const editState = useWikiEditing(workspaceSlug, pageData.page, pageData.latestRevision?.id ?? null)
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
