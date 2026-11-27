import { renderHtmlFromDocument } from '@comark/html'
import footnotes from '@comark/html/plugins/footnotes'
import math, { Math as MathComponent } from '@comark/html/plugins/math'
import mermaid, { Mermaid } from '@comark/html/plugins/mermaid'
import shiki from '@comark/html/plugins/shiki'
import toc from '@comark/html/plugins/toc'
import type { TocLink } from '@comark/html/plugins/toc'
import { createMarkdownParser } from 'comark'
import type { ComarkPlugin } from 'comark'
import githubDark from 'shiki/themes/github-dark.mjs'
import githubLight from 'shiki/themes/github-light.mjs'

export type MarkdownHeading = Readonly<{
  id: string
  level: number
  text: string
}>
const flattenHeadings = (links: TocLink[]): MarkdownHeading[] =>
  links.flatMap((link) => [
    { id: link.id, level: link.depth, text: link.text },
    ...flattenHeadings(link.children ?? []),
  ])

/**
 * Render a fresh Comark document with its matching HTML components and heading metadata.
 *
 * @param {string} markdown The source document.
 * @param {ComarkPlugin} wikiLinkPlugin Wiki link resolution for this document's workspace and project.
 * @returns {Promise<Readonly<{ rawHtml: string; toc: MarkdownHeading[] }>>} Plugin output for sanitization and headings from the same parse.
 */
export const compileMarkdown = async function compileMarkdown(
  markdown: string,
  wikiLinkPlugin: ComarkPlugin,
): Promise<Readonly<{ rawHtml: string; toc: MarkdownHeading[] }>> {
  const plugins = [
    footnotes(),
    math(),
    mermaid(),
    shiki({ themes: { light: githubLight, dark: githubDark }, registerDefaultThemes: false }),
    wikiLinkPlugin,
    toc(),
  ] as const
  // Per invocation parser keeps tenant text out of a shared incremental parser cache.
  const document = await createMarkdownParser({ plugins })(markdown)
  const rawHtml = await renderHtmlFromDocument(document, { components: { Math: MathComponent, Mermaid } })
  return { rawHtml, toc: flattenHeadings(document.meta.toc.links) }
}
