import { Array, Predicate, Schema } from 'effect'
import { Head } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Native HTML, head and safe Markdown are published through Effect's HTML entry point.
import { Html, HtmlHead, Markdown, MarkdownParser } from 'effect/ui/html'

import { Draft, WikiSeedDataSchema } from '#contracts/web-schemas/wiki.ts'
import { formatTimestamp } from '@/features/timestamp.ts'

import { wikiHref } from './wiki-paths.ts'

const HistoryProps = Schema.Struct({ seed: WikiSeedDataSchema })
const diffPath = (slug: string, revisionId: string): string =>
  `/wiki/${encodeURIComponent(slug)}/revisions/${encodeURIComponent(revisionId)}`
const pagePath = (slug: string): string => `/wiki/${encodeURIComponent(slug)}`

export const WikiHistory = Html.component({
  name: 'WikiHistory',
  props: HistoryProps,
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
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

const DiffProps = Schema.Struct({ seed: WikiSeedDataSchema, diff: Schema.String, revisionId: Schema.String })
export const WikiRevision = Html.component({
  name: 'WikiRevision',
  props: DiffProps,
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: (page) => page.model,
  head: () => [Head.title('Wiki revision · Projektor'), HtmlHead.lang('en')],
  view: (html) => {
    const { seed, diff, revisionId } = html.props
    const revision = seed.revisions.find((item) => item.id === revisionId)
    const back = wikiHref(seed, pagePath(seed.slug))
    const metadata = revision
      ? `${revision.author_name ?? 'Unknown'} · ${formatTimestamp(revision.created_at)}`
      : 'Unknown revision'
    return html.main.children(
      html.a.attr('href', back).children('Back to page'),
      html.h1.children(`Revision of ${seed.page?.title ?? 'wiki page'}`),
      html.p.children(metadata),
      html.p.children('Changes from this revision to the current page:'),
      html.pre.children(diff || 'No changes.'),
    )
  },
})

const PreviewProps = Schema.Struct({ seed: WikiSeedDataSchema, draft: Draft })
export const WikiDraftPreview = Html.component({
  name: 'WikiDraftPreview',
  props: PreviewProps,
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: (page) => page.model,
  head: () => [Head.title('Draft preview · Projektor'), HtmlHead.lang('en')],
  view: (html) => {
    const { seed, draft } = html.props
    const edit = wikiHref(seed, `${pagePath(seed.slug)}/edit`)
    const body = MarkdownParser.parseMarkdownLenient(draft?.content ?? '').document
    return html.main.children(
      html.a.attr('href', edit).children('Back to editing'),
      html.p.children('Saved personal draft preview. This content is not published.'),
      html.h1.children(draft?.title ?? 'Draft'),
      Markdown.view(html, body),
    )
  },
})
