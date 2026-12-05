import { Array, Predicate, Schema } from 'effect'
import { Head } from 'effect/ui'
import type { View } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Native HTML and document metadata are published through Effect's HTML entry point.
import { Html, HtmlHead } from 'effect/ui/html'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { WikiSeedDataSchema } from '#contracts/web-schemas/wiki.ts'
import type { RenderedMarkdown } from '@/components/markdown/render.ts'
import { formatTimestamp } from '@/features/timestamp.ts'

import { wikiHref, wikiRevisionRestorePath } from './wiki-paths.ts'

export const WIKI_MARKDOWN_ID = 'projektor-wiki-markdown'
export const WikiToc = Schema.Array(Schema.Struct({ id: Schema.String, level: Schema.Number, text: Schema.String }))
const MIN_TOC_ENTRIES = 3
const FIRST_HEADING_LEVEL = 1
const INDENT_PER_LEVEL_REM = 0.75

// oxlint-disable-next-line eslint/id-length -- H is Effect UI's native HTML builder type.
type HtmlBuilder = Html.H<never>

const tocNavigation = (html: HtmlBuilder, toc: RenderedMarkdown['toc']): View.Content<never> | undefined => {
  if (toc.length < MIN_TOC_ENTRIES) {
    return undefined
  }
  const links = toc.map(({ id, level, text }) => {
    const link = html.a.attr('href', `#${encodeURIComponent(id)}`).children(text)
    return html.li
      .key(id)
      .style({ paddingInlineStart: `${(level - FIRST_HEADING_LEVEL) * INDENT_PER_LEVEL_REM}rem` })
      .children(link)
  })
  const contents = html.details
    .attr('open', '')
    .children(html.summary.children(`Contents (${toc.length})`), html.ol.children(links))
  return html.nav.attr('aria-label', 'Table of contents').children(contents)
}

export const wikiMarkdown = (html: HtmlBuilder, toc: RenderedMarkdown['toc']): View.Content<never> =>
  html.article.class('min-w-0').children(tocNavigation(html, toc), html.div.id(WIKI_MARKDOWN_ID))

const HistoryProps = Schema.Struct({ seed: WikiSeedDataSchema })
const diffPath = (slug: string, revisionId: string): string =>
  `/wiki/${encodeURIComponent(slug)}/revisions/${encodeURIComponent(revisionId)}`
const pagePath = (slug: string): string => `/wiki/${encodeURIComponent(slug)}`

export const WikiHistory = Html.component({
  name: 'WikiHistory',
  props: HistoryProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: (page) => page.model,
  view: (html) => {
    const { seed } = html.props
    const revisions = seed.revisions.map((revision) => {
      const link = wikiHref(seed, diffPath(seed.slug, revision.id))
      const label = `${revision.author_name ?? 'Unknown'} · ${formatTimestamp(revision.created_at)}`
      return html.li
        .key(revision.id)
        .children(
          html.a.attr('href', link).children(label),
          Predicate.isNotNullish(revision.summary) ? html.span.children(`: ${revision.summary}`) : undefined,
        )
    })
    const preview = wikiHref(seed, `${pagePath(seed.slug)}/preview`)
    return html.section.children(
      html.h2.children('History'),
      Array.isArrayNonEmpty(revisions) ? html.ol.children(revisions) : html.p.children('No revisions yet.'),
      seed.draft && !seed.publicViewer ? html.a.attr('href', preview).children('Preview your saved draft') : undefined,
    )
  },
})

const DiffProps = Schema.Struct({
  seed: WikiSeedDataSchema,
  diff: Schema.String,
  revisionId: Schema.String,
  canWrite: Schema.Boolean,
})
export const WikiRevision = Html.component({
  name: 'WikiRevision',
  props: DiffProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: (page) => page.model,
  head: () => [Head.title('Wiki revision · Projektor'), HtmlHead.lang('en')],
  view: (html) => {
    const { seed, diff, revisionId, canWrite } = html.props
    const { page } = seed
    const revision = seed.revisions.find((item) => item.id === revisionId)
    const baseRevisionId = page?.revisionId
    const back = wikiHref(seed, pagePath(page?.slug ?? seed.slug))
    const restore = page && wikiHref(seed, wikiRevisionRestorePath(page.id, revisionId))
    const metadata = revision
      ? `${revision.author_name ?? 'Unknown'} · ${formatTimestamp(revision.created_at)}`
      : 'Unknown revision'
    return html.main.children(
      html.a.attr('href', back).children('Back to page'),
      html.h1.children(`Revision of ${seed.page?.title ?? 'wiki page'}`),
      html.p.children(metadata),
      html.p.children('Changes from this revision to the current page:'),
      html.pre.children(diff || 'No changes.'),
      canWrite && isNonEmptyText(restore) && revision && isNonEmptyText(baseRevisionId)
        ? html.form
            .attr('method', 'post')
            .attr('action', restore)
            .attr('aria-label', 'Restore this revision')
            .children(
              html.p.children('This replaces the published content and keeps its current version in history.'),
              html.input.attr('type', 'hidden').attr('name', 'baseRevisionId').attr('value', baseRevisionId),
              html.button.class('btn btn-outline').attr('type', 'submit').children('Restore this revision'),
            )
        : undefined,
    )
  },
})

const PreviewProps = Schema.Struct({ seed: WikiSeedDataSchema, title: Schema.String, toc: WikiToc })
export const WikiDraftPreview = Html.component({
  name: 'WikiDraftPreview',
  props: PreviewProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: (page) => page.model,
  head: () => [Head.title('Draft preview · Projektor'), HtmlHead.lang('en')],
  view: (html) => {
    const { seed, title, toc } = html.props
    const edit = wikiHref(seed, `${pagePath(seed.slug)}/edit`)
    return html.main.children(
      html.a.attr('href', edit).children('Back to editing'),
      html.p.children('Saved personal draft preview. This content is not published.'),
      html.h1.children(title),
      wikiMarkdown(html, toc),
    )
  },
})
