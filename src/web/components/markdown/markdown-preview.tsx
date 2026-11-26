'use client'

import { useEffect, useState } from 'react'
import type { JSX } from 'react'

import { renderMarkdownDocument } from './render.ts'
import type { MarkdownOptions, RenderedMarkdown } from './render.ts'

// oxlint-disable-next-line import/no-unassigned-import -- Vite includes KaTeX fonts and layout with the Markdown preview.
import 'katex/dist/katex.min.css'
// oxlint-disable-next-line import/no-unassigned-import -- Vite loads preview styles after KaTeX when this module is used.
import './markdown.css'

const empty: RenderedMarkdown = { html: '', toc: [] }

/**
 * Local rendering only, no API dispatcher. Debounce and ignore superseded async work.
 *
 * @param {string} content The Markdown to preview.
 * @param {MarkdownOptions} options Rendering and Wiki link resolution settings for the document.
 * @param {RenderedMarkdown} initial Canonical rendered content supplied by the server, when available.
 * @param {number} delay The debounce interval in milliseconds for local rendering.
 * @returns {RenderedMarkdown} The canonical preview or the most recent local rendering state.
 */
export const useMarkdownPreview = function useMarkdownPreview(
  content: string,
  options: MarkdownOptions = {},
  initial?: RenderedMarkdown,
  delay = 200,
): RenderedMarkdown {
  const key = JSON.stringify(options)
  const [result, setResult] = useState(() => ({ content, key, document: empty }))
  useEffect((): (() => void) | undefined => {
    if (initial || (result.content === content && result.key === key && result.document !== empty)) {
      return undefined
    }
    let active = true
    const applyPreview = (document: RenderedMarkdown): void => {
      if (active) {
        setResult({ content, key, document })
      }
    }
    const timer = setTimeout(() => {
      void renderMarkdownDocument(content, JSON.parse(key) as MarkdownOptions).then(applyPreview, () => {
        applyPreview({ html: '<p>Unable to render Markdown.</p>', toc: [] })
      })
    }, delay)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [content, key, delay, result, initial])
  // Canonical SSR/action props win immediately, without a replacement client store.
  if (initial) {
    return initial
  }
  // Do not display a previous entity's body while a new render is pending.
  return result.content === content && result.key === key ? result.document : empty
}

export const MarkdownPreview = ({
  content,
  initial,
  className = '',
  options,
}: Readonly<{
  content: string
  initial?: RenderedMarkdown
  className?: string
  options?: MarkdownOptions
}>): JSX.Element => {
  const { html } = useMarkdownPreview(content, options, initial)
  return (
    <div
      className={`markdown-content prose prose-sm max-w-none ${className}`}
      // oxlint-disable-next-line react/no-danger -- Canonical HTML and local previews come from the sanitized Comark renderer.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
