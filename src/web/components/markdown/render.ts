import type { ComarkPlugin } from 'comark'
import { Effect, String, Predicate } from 'effect'
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs'
import sanitizeHtml from 'sanitize-html'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'

import { compileMarkdown } from './comark.ts'
import type { MarkdownHeading, MarkdownRenderError } from './comark.ts'
import type { MarkdownOptions } from './options.ts'

export { MarkdownRenderError } from './comark.ts'
export type { MarkdownOptions } from './options.ts'
export type { MarkdownHeading } from './comark.ts'

export type RenderedMarkdown = Readonly<{
  html: string
  toc: MarkdownHeading[]
}>

const OPEN_NESTING = 1
const CLOSE_NESTING = -1
const NO_NESTING = 0
const INITIAL_LINK_DEPTH = 0
const WIKI_LINK_PREFIX = '[['

const wikiLinkNesting = function wikiLinkNesting(
  token: Readonly<{ type: string }>,
): typeof OPEN_NESTING | typeof CLOSE_NESTING | typeof NO_NESTING {
  if (token.type === 'link_open') {
    return OPEN_NESTING
  }
  if (token.type === 'link_close') {
    return CLOSE_NESTING
  }
  return NO_NESTING
}

const markdownAllowedTags = function markdownAllowedTags(): string[] {
  return [
    ...sanitizeHtml.defaults.allowedTags,
    'img',
    'details',
    'summary',
    'input',
    'svg',
    'g',
    'defs',
    'marker',
    'path',
    'rect',
    'line',
    'polyline',
    'polygon',
    'circle',
    'ellipse',
    'text',
    'tspan',
    'title',
  ]
}

const markdownAllowedAttributes = function markdownAllowedAttributes(): Record<string, string[]> {
  return {
    '*': ['class', 'id', 'title', 'aria-label', 'aria-hidden', 'role', 'style'],
    a: ['href', 'rel', 'data-footnote-ref', 'data-footnote-backref'],
    img: ['src', 'alt', 'width', 'height'],
    input: ['type', 'checked', 'disabled'],
    th: ['align'],
    td: ['align'],
    svg: ['xmlns', 'viewBox', 'width', 'height', 'fill', 'stroke'],
    g: ['transform', 'fill', 'stroke', 'stroke-width'],
    marker: ['viewBox', 'refX', 'refY', 'markerWidth', 'markerHeight', 'orient', 'markerUnits'],
    path: ['d', 'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'marker-end', 'marker-start'],
    rect: ['x', 'y', 'width', 'height', 'rx', 'ry', 'fill', 'stroke', 'stroke-width'],
    line: ['x1', 'x2', 'y1', 'y2', 'stroke', 'stroke-width', 'marker-end'],
    polyline: ['points', 'fill', 'stroke', 'stroke-width', 'marker-end'],
    polygon: ['points', 'fill', 'stroke', 'stroke-width'],
    circle: ['cx', 'cy', 'r', 'fill', 'stroke'],
    ellipse: ['cx', 'cy', 'rx', 'ry', 'fill', 'stroke'],
    text: ['x', 'y', 'dx', 'dy', 'fill', 'font-size', 'font-family', 'font-weight', 'text-anchor', 'dominant-baseline'],
    tspan: ['x', 'y', 'dx', 'dy'],
  }
}

const markdownAllowedStyles = function markdownAllowedStyles(): Record<string, Record<string, RegExp[]>> {
  return {
    '*': {
      color: [/^#[\da-f]{3,8}$/iu],
      'background-color': [/^#[\da-f]{3,8}$/iu],
      '--shiki-light': [/^#[\da-f]{3,8}$/iu],
      '--shiki-dark': [/^#[\da-f]{3,8}$/iu],
      ...Object.fromEntries(
        ['--bg', '--fg', '--line', '--accent', '--muted', '--surface', '--border'].map((property) => [
          property,
          [/^#[\da-f]{3,8}$/iu],
        ]),
      ),
      'font-style': [/^(?:normal|italic)$/u],
      'font-weight': [/^(?:normal|bold|[1-9]00)$/u],
      'text-decoration': [/^(?:none|underline|line-through)$/u],
      ...Object.fromEntries(
        [
          'height',
          'width',
          'min-width',
          'top',
          'left',
          'margin-left',
          'margin-right',
          'margin-top',
          'padding-left',
          'vertical-align',
          'border-bottom-width',
        ].map((property) => [property, [/^-?\d*(?:\.\d+)?(?:em|ex|px|%)$/u]]),
      ),
    },
  }
}

const transformMarkdownTag = function transformMarkdownTag(
  tagName: string,
  attribs: Record<string, string>,
): { tagName: string; attribs: Record<string, string> } {
  const retained = Object.fromEntries(
    Object.entries(attribs).filter(([key, value]) => {
      if (key === 'fill' || key === 'stroke') {
        return (
          !value || /^(?:[a-zA-Z]+|#[\da-fA-F]{3,8}|[vV][aA][rR]\(--[\w-]+\)|[uU][rR][lL]\(#[\w-]+\))$/u.test(value)
        )
      }
      if (key === 'marker-end' || key === 'marker-start') {
        return !value || /^(?:none|url\(#[\w-]+\))$/u.test(value)
      }
      return true
    }),
  )
  if (tagName === 'input') {
    retained.type = 'checkbox'
    retained.disabled = ''
  }
  return { tagName, attribs: retained }
}

/**
 * Final allowlist applies equally to authored HTML and plugin-generated HTML/SVG.
 *
 * @param {string} html The HTML produced from authored Markdown and its rendering plugins.
 * @returns {string} The HTML after the Markdown output allowlist is applied.
 */
export const sanitizeMarkdownHtml = function sanitizeMarkdownHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: markdownAllowedTags(),
    allowedAttributes: markdownAllowedAttributes(),
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false,
    parser: { lowerCaseTags: false, lowerCaseAttributeNames: false },
    allowedStyles: markdownAllowedStyles(),
    transformTags: { '*': transformMarkdownTag },
  })
}

const foldWikiTitle = function foldWikiTitle(title: string): string {
  return title.normalize('NFC').toLowerCase()
}

type WikiLink = Readonly<{
  label: string
  href: string
  slug: string | undefined
}>

const resolveWikiLink = function resolveWikiLink(
  match: RegExpExecArray,
  pages: ReadonlyMap<string, string>,
  scoped: (path: string) => string,
): WikiLink {
  const parts: Record<string, string | undefined> | undefined = match.groups
  const title = parts?.title?.trim() ?? ''
  const label = parts?.label?.trim() ?? title
  const slug = pages.get(foldWikiTitle(title))
  const path =
    Predicate.isNotNullish(slug) && String.isNonEmpty(slug)
      ? `/wiki/${encodeURIComponent(slug)}`
      : `/wiki?createTitle=${encodeURIComponent(title)}`
  return { label, slug, href: scoped(path) }
}

const isResolvedWikiLink = function isResolvedWikiLink(link: WikiLink): boolean {
  return Predicate.isNotNullish(link.slug) && String.isNonEmpty(link.slug)
}

const appendUnresolvedWikiLinkLabel = function appendUnresolvedWikiLinkLabel(state: StateInline, label: string): void {
  state.push('mdc_inline_span', 'span', OPEN_NESTING)
  state.push('text', '', NO_NESTING).content = `${label} `
}

const appendWikiLinkAnchor = function appendWikiLinkAnchor(state: StateInline, link: WikiLink): void {
  state.push('link_open', 'a', OPEN_NESTING).attrSet('href', link.href)
  state.push('text', '', NO_NESTING).content = isResolvedWikiLink(link) ? link.label : '+'
  state.push('link_close', 'a', CLOSE_NESTING)
}

const appendWikiLinkTokens = function appendWikiLinkTokens(state: StateInline, link: WikiLink): void {
  if (!isResolvedWikiLink(link)) {
    appendUnresolvedWikiLinkLabel(state, link.label)
  }
  appendWikiLinkAnchor(state, link)
  if (!isResolvedWikiLink(link)) {
    state.push('mdc_inline_span', 'span', CLOSE_NESTING)
    state.push('mdc_inline_props', '', NO_NESTING).attrSet('class', 'wiki-link-broken')
  }
}

const wikiLinks = function wikiLinks(options?: MarkdownOptions): ComarkPlugin {
  const pages = new Map(options?.pages?.map((page) => [foldWikiTitle(page.title), page.slug]))
  const scoped = (path: string): string => {
    const url = new URL(path, 'https://wiki.invalid')
    if (isNonEmptyText(options?.workspaceSlug)) {
      url.searchParams.set('workspace', options.workspaceSlug)
    }
    if (isNonEmptyText(options?.projectId)) {
      url.searchParams.set('projectId', options.projectId)
    } else if (isNonEmptyText(options?.workspaceSlug)) {
      url.searchParams.set('scope', 'workspace')
    }
    return `${url.pathname}${url.search}${url.hash}`
  }
  return {
    name: 'projektor-wiki-links',
    markdownItPlugins: [
      (md) => {
        md.inline.ruler.before('link', 'projektor_wiki_link', (state, silent) => {
          if (
            !options?.pages ||
            state.tokens.reduce((depth, token) => depth + wikiLinkNesting(token), INITIAL_LINK_DEPTH) >
              INITIAL_LINK_DEPTH ||
            state.src.slice(state.pos, state.pos + WIKI_LINK_PREFIX.length) !== WIKI_LINK_PREFIX
          ) {
            return false
          }
          const match = /^\[\[(?<title>[^\]|]+?)(?:\|(?<label>[^\]]+?))?\]\]/u.exec(
            state.src.slice(state.pos, state.posMax),
          )
          if (!match) {
            return false
          }
          if (!silent) {
            appendWikiLinkTokens(state, resolveWikiLink(match, pages, scoped))
          }
          state.pos += match[0].length
          return true
        })
      },
    ],
  }
}

/**
 * Render stored Wiki Markdown at request time with the default parser settings.
 *
 * @param {string} markdown The Markdown document to parse and render.
 * @param {MarkdownOptions} options The optional Wiki page catalog and scope used for links.
 * @returns {Effect.Effect<RenderedMarkdown, MarkdownRenderError>} The sanitized HTML and the flattened table of contents.
 */
export const renderMarkdownDocument = function renderMarkdownDocument(
  markdown: string,
  options?: MarkdownOptions,
): Effect.Effect<RenderedMarkdown, MarkdownRenderError> {
  return Effect.map(compileMarkdown(markdown, wikiLinks(options)), ({ rawHtml, toc }) => ({
    html: sanitizeMarkdownHtml(rawHtml),
    toc,
  }))
}
