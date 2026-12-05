'use client'

import type { JSX } from 'react'

import type { MarkdownOptions, RenderedMarkdown } from './render.ts'
import { useMarkdownPreview } from './use-markdown-preview.ts'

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
      // oxlint-disable-next-line react/no-danger, react-perf/jsx-no-new-object-as-prop -- The current canonical or preview HTML comes from the sanitized Comark renderer.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
