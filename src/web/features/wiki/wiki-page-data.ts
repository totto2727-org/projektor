'use client'

import { Predicate } from 'effect'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'

import type { RenderedMarkdown } from '@/components/markdown/render.ts'

import type { WikiRevision } from './revisions-history.tsx'
import type { WikiPageData, WikiSeed } from './wiki-page-model.ts'
import { useWikiSeed } from './wiki-seed-context.ts'

const LATEST_REVISION_INDEX = 0
const MIN_TOC_ENTRIES = 3

interface ContentMount {
  contentRef: RefObject<HTMLDivElement | null>
}

export interface WikiPageLoadState {
  page: WikiPageData | undefined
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

export const useWikiPageData = function useWikiPageData(
  _workspaceSlug: string | undefined,
  _slug: string,
): WikiPageLoadState {
  const seed = useWikiSeed()
  const seedPage = seed.page ?? undefined
  const [deletedPageId, setDeletedPageId] = useState<string>()
  const [previousPage, setPreviousPage] = useState(seedPage)
  if (previousPage !== seedPage) {
    setPreviousPage(seedPage)
    if (seedPage) {
      setDeletedPageId(undefined)
    }
  }
  const page = seedPage?.id === deletedPageId && Predicate.isNotNullish(deletedPageId) ? undefined : seedPage
  const markPageDeleted = (): void => {
    setDeletedPageId(seedPage?.id)
  }
  const loading = false
  const error = seed.slug && !seedPage ? '404' : undefined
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

export const useTableOfContents = function useTableOfContents(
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
