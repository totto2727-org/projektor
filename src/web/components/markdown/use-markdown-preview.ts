'use client'

import { Result } from 'effect'
import { useEffect, useState } from 'react'

import { decodeMarkdownOptions } from './options.ts'
import { renderMarkdownDocument } from './render.ts'
import type { MarkdownOptions, RenderedMarkdown } from './render.ts'

// oxlint-disable-next-line import/no-unassigned-import -- Vite includes KaTeX fonts and layout with the Markdown preview.
import 'katex/dist/katex.min.css'
// oxlint-disable-next-line import/no-unassigned-import -- Vite loads preview styles after KaTeX when this module is used.
import './markdown.css'

const PREVIEW_DEBOUNCE_MS = 200
const empty: RenderedMarkdown = { html: '', toc: [] }

/**
 * Local rendering only, no API dispatcher. Debounce and ignore superseded async work.
 *
 * @param {string} content The Markdown to preview.
 * @param {MarkdownOptions} options Rendering and Wiki link resolution settings for the document.
 * @param {RenderedMarkdown} initial Canonical rendered content supplied by the server, when available.
 * @returns {RenderedMarkdown} The canonical preview or the most recent local rendering state.
 */
export const useMarkdownPreview = function useMarkdownPreview(
  content: string,
  options: MarkdownOptions = {},
  initial?: RenderedMarkdown,
): RenderedMarkdown {
  const key = JSON.stringify(options)
  const [result, setResult] = useState(() => ({ content, key, document: empty }))
  useEffect((): (() => void) | undefined => {
    if (initial || (result.content === content && result.key === key && result.document !== empty)) {
      return undefined
    }
    // oxlint-disable-next-line rules/no-let -- Cleanup must prevent an earlier asynchronous render from updating the current preview.
    let active = true
    const applyPreview = (document: RenderedMarkdown): void => {
      if (active) {
        setResult({ content, key, document })
      }
    }
    const showRenderFailure = (): void => {
      applyPreview({ html: '<p>Unable to render Markdown.</p>', toc: [] })
    }
    const timer = setTimeout(() => {
      const decoded = decodeMarkdownOptions(key)
      if (Result.isFailure(decoded)) {
        showRenderFailure()
        return
      }
      // oxlint-disable-next-line promise/prefer-await-to-then -- Apply a settled render before a queued cleanup, and use the fallback only for render failures.
      void renderMarkdownDocument(content, decoded.success).then(applyPreview, showRenderFailure)
    }, PREVIEW_DEBOUNCE_MS)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [content, key, result, initial])
  // Canonical SSR/action props win immediately, without a replacement client store.
  if (initial) {
    return initial
  }
  // Do not display a previous entity's body while a new render is pending.
  return result.content === content && result.key === key ? result.document : empty
}
