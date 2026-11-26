import { renderHtmlFromDocument } from '@comark/html'
import footnotes from '@comark/html/plugins/footnotes'
import math, { Math as MathComponent } from '@comark/html/plugins/math'
import mermaid, { Mermaid } from '@comark/html/plugins/mermaid'
import shiki from '@comark/html/plugins/shiki'
import toc from '@comark/html/plugins/toc'
import type { TocLink } from '@comark/html/plugins/toc'
import { createMarkdownParser } from 'comark'
import type { ComarkPlugin } from 'comark'
import { String, Predicate } from 'effect'
import sanitizeHtml from 'sanitize-html'
import githubDark from 'shiki/themes/github-dark.mjs'
import githubLight from 'shiki/themes/github-light.mjs'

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

export type MarkdownHeading = Readonly<{
  id: string
  level: number
  text: string
}>
export type RenderedMarkdown = Readonly<{
  html: string
  toc: Readonly<MarkdownHeading[]>
}>
export type MarkdownOptions = Readonly<{
  pages?: Readonly<{ title: string; slug: string }[]>
  workspaceSlug?: string
  projectId?: string
}>

/**
 * Final allowlist applies equally to authored HTML and plugin-generated HTML/SVG.
 *
 * @param {string} html The HTML produced from authored Markdown and its rendering plugins.
 * @returns {string} The HTML after the Markdown output allowlist is applied.
 */
export const sanitizeMarkdownHtml = function sanitizeMarkdownHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: [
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
    ],
    allowedAttributes: {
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
      text: [
        'x',
        'y',
        'dx',
        'dy',
        'fill',
        'font-size',
        'font-family',
        'font-weight',
        'text-anchor',
        'dominant-baseline',
      ],
      tspan: ['x', 'y', 'dx', 'dy'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false,
    parser: { lowerCaseTags: false, lowerCaseAttributeNames: false },
    allowedStyles: {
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
    },
    transformTags: {
      '*': (tagName, attribs) => {
        const retained = Object.fromEntries(
          Object.entries(attribs).filter(([key, value]) => {
            if (key === 'fill' || key === 'stroke') {
              return (
                !value ||
                /^(?:[a-zA-Z]+|#[\da-fA-F]{3,8}|[vV][aA][rR]\(--[\w-]+\)|[uU][rR][lL]\(#[\w-]+\))$/u.test(value)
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
      },
    },
  })
}

const wikiLinks = function wikiLinks(options: MarkdownOptions): ComarkPlugin {
  const fold = (title: string): string => title.normalize('NFC').toLowerCase()
  const pages = new Map(options.pages?.map((page) => [fold(page.title), page.slug]))
  const scoped = (path: string): string => {
    const url = new URL(path, 'https://wiki.invalid')
    if (options.workspaceSlug) {
      url.searchParams.set('workspace', options.workspaceSlug)
    }
    if (options.projectId) {
      url.searchParams.set('projectId', options.projectId)
    } else if (options.workspaceSlug) {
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
            !options.pages ||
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
            const parts: Record<string, string | undefined> | undefined = match.groups
            const title = parts?.title?.trim() ?? ''
            const label = parts?.label?.trim() ?? title
            const slug = pages.get(fold(title))
            if (Predicate.isNullish(slug) || String.isEmpty(slug)) {
              state.push('mdc_inline_span', 'span', OPEN_NESTING)
              state.push('text', '', NO_NESTING).content = `${label} `
            }
            state
              .push('link_open', 'a', OPEN_NESTING)
              .attrSet(
                'href',
                scoped(
                  Predicate.isNotNullish(slug) && String.isNonEmpty(slug)
                    ? `/wiki/${encodeURIComponent(slug)}`
                    : `/wiki?createTitle=${encodeURIComponent(title)}`,
                ),
              )
            state.push('text', '', NO_NESTING).content =
              Predicate.isNotNullish(slug) && String.isNonEmpty(slug) ? label : '+'
            state.push('link_close', 'a', CLOSE_NESTING)
            if (Predicate.isNullish(slug) || String.isEmpty(slug)) {
              state.push('mdc_inline_span', 'span', CLOSE_NESTING)
              state.push('mdc_inline_props', '', NO_NESTING).attrSet('class', 'wiki-link-broken')
            }
          }
          state.pos += match[0].length
          return true
        })
      },
    ],
  }
}

/**
 * Runtime rendering, not an Effront build-time Markdown resource. Parser defaults stay enabled.
 *
 * @param {string} markdown The Markdown document to parse and render.
 * @param {MarkdownOptions} options The optional Wiki page catalog and scope used for links.
 * @returns {Promise<RenderedMarkdown>} The sanitized HTML and the flattened table of contents.
 */
export const renderMarkdownDocument = async function renderMarkdownDocument(
  markdown: string,
  options: MarkdownOptions = {},
): Promise<RenderedMarkdown> {
  const plugins = [
    footnotes(),
    math(),
    mermaid(),
    shiki({ themes: { light: githubLight, dark: githubDark }, registerDefaultThemes: false }),
    wikiLinks(options),
    toc(),
  ] as const
  // Per invocation parser keeps tenant text out of a shared incremental parser cache.
  const document = await createMarkdownParser({ plugins })(markdown)
  const html = sanitizeMarkdownHtml(
    await renderHtmlFromDocument(document, {
      components: { Math: MathComponent, Mermaid },
    }),
  )
  const flatten = (links: TocLink[]): MarkdownHeading[] =>
    links.flatMap((link) => [{ id: link.id, level: link.depth, text: link.text }, ...flatten(link.children ?? [])])
  return { html, toc: flatten(document.meta.toc.links) }
}
