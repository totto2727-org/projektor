import { Array, Predicate, Schema } from 'effect'
import { Head } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'

import type { BrandConfig } from '#contracts/deployment-brand.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { SharedIssue } from '#contracts/web-schemas/share.ts'
import { formatTimestampDate } from '@/features/timestamp.ts'

export const SHARE_BODY_ID = 'shared-issue-description'
const ShareBrand = Schema.Struct({
  name: Schema.String,
  accent: Schema.optionalKey(Schema.String),
  onAccent: Schema.optionalKey(Schema.String),
  fontFamily: Schema.optionalKey(Schema.String),
  logoUrl: Schema.optionalKey(Schema.String),
})
const IssuePageProps = Schema.Struct({ issue: SharedIssue, brand: ShareBrand })
type PublicBrand = typeof ShareBrand.Type
type PublicIssue = typeof SharedIssue.Type

const hexColor = (value: string | null | undefined): string | undefined =>
  isNonEmptyText(value) && /^#(?:[\da-f]{3}|[\da-f]{6})$/iu.test(value) ? value : undefined

const safeFontFamily = (value: string | undefined): string | undefined =>
  isNonEmptyText(value) && /^[\p{L}\p{N} '".,-]+$/u.test(value) ? value : undefined

const httpsAsset = (value: string | null | undefined): string | undefined =>
  isNonEmptyText(value) && URL.parse(value)?.protocol === 'https:' ? value : undefined

const safeLogo = (value: string | null | undefined): string | undefined =>
  isNonEmptyText(value) && /^\/(?!\/)[^\\\s]*$/u.test(value) ? value : httpsAsset(value)

// Public capability pages do not load the configured remote stylesheet, which could read the token in a logo URL.
export const layerShareBrand = (base: BrandConfig, issue: PublicIssue): PublicBrand => {
  const accent = hexColor(issue.brand.accent) ?? hexColor(base.accent)
  const onAccent = hexColor(issue.brand.onAccent) ?? hexColor(base.onAccent)
  const fontFamily = safeFontFamily(issue.brand.fontFamily)
  const logoUrl = safeLogo(issue.brand.logoUrl) ?? safeLogo(base.logoUrl)
  return {
    name: issue.brand.displayName ?? base.name,
    ...(Predicate.isNotNullish(accent) ? { accent } : undefined),
    ...(Predicate.isNotNullish(onAccent) ? { onAccent } : undefined),
    ...(Predicate.isNotNullish(fontFamily) ? { fontFamily } : undefined),
    ...(Predicate.isNotNullish(logoUrl) ? { logoUrl } : undefined),
  }
}

const priorityLabels: Readonly<Record<string, string>> = {
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  none: 'No priority',
}
const priorityLabel = (priority: string): string =>
  Object.hasOwn(priorityLabels, priority) ? (priorityLabels[priority] ?? priority) : priority

const IssueHeader = Html.component({
  name: 'SharedIssueHeader',
  props: SharedIssue,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: (page) => page.model,
  view: (html) => {
    const issue = html.props
    const priority = html.span
      .class('badge')
      .attr('data-priority', issue.priority)
      .children(priorityLabel(issue.priority))
    const status = isNonEmptyText(issue.status_name) ? html.span.class('badge').children(issue.status_name) : undefined
    const project = isNonEmptyText(issue.project_name)
      ? html.span.children(issue.project_name, isNonEmptyText(issue.project_key) ? ` (${issue.project_key})` : '')
      : undefined
    const assignee = isNonEmptyText(issue.assignee_name)
      ? html.span.children(`Assignee: ${issue.assignee_name}`)
      : undefined
    const created = html.span.children(`Created ${formatTimestampDate(issue.created_at)}`)
    return html.header.children(
      html.div.class('share-meta').children(priority, status, project),
      html.h1.children(issue.title),
      html.div.class('share-meta').children(assignee, created),
    )
  },
})

const SharedFields = Html.component({
  name: 'SharedIssueFields',
  props: Schema.Struct({ fields: SharedIssue.fields.customFields }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: (page) => page.model,
  view: (html) =>
    html.section
      .class('share-fields')
      .children(
        html.h2.children('Fields'),
        html.dl.children(
          html.props.fields.map((field) =>
            html.div.key(field.key).children(html.dt.children(field.label), html.dd.children(field.value)),
          ),
        ),
      ),
})

export const SharedIssuePage = Html.component({
  name: 'SharedIssuePage',
  props: IssuePageProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: (page) => page.model,
  head: ({ props: { brand } }) => {
    const title = `Shared Issue - ${brand.name}`
    const description = `Shared issue from ${brand.name}.`
    return [
      Head.title(title),
      HtmlHead.lang('en'),
      HtmlHead.meta({ name: 'description', content: description }),
      HtmlHead.meta({ name: 'robots', content: 'noindex, nofollow' }),
      HtmlHead.meta({ property: 'og:title', content: title }),
      HtmlHead.meta({ property: 'og:description', content: description }),
      HtmlHead.link({ rel: 'icon', href: brand.logoUrl ?? '/favicon.svg' }),
      HtmlHead.link({ rel: 'apple-touch-icon', href: brand.logoUrl ?? '/icon-192.png' }),
    ]
  },
  view: (html) => {
    const { brand, issue } = html.props
    const signIn = html.a.attr('href', '/').children('Sign in to collaborate →')
    const notice = html.div
      .class('share-notice')
      .children(html.span.children(`Shared view · Expires ${formatTimestampDate(issue.expires_at)}`), signIn)
    const body = isNonEmptyText(issue.body)
      ? html.div.attr('id', SHARE_BODY_ID)
      : html.p.class('share-empty').children('No description.')
    const fields = Array.isReadonlyArrayNonEmpty(issue.customFields)
      ? SharedFields(html, { props: { fields: issue.customFields } })
      : undefined
    return html.main
      .class('share-page')
      .style({
        '--share-accent': brand.accent,
        '--share-on-accent': brand.onAccent,
        fontFamily: brand.fontFamily,
      })
      .children(notice, html.article.children(IssueHeader(html, { props: issue }), body, fields))
  },
})

export const ShareProblemPage = Html.component({
  name: 'ShareProblemPage',
  props: Schema.Struct({ missing: Schema.Boolean }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: (page) => page.model,
  head: ({ props: { missing } }) => [
    HtmlHead.lang('en'),
    Head.title(missing ? 'Link not found or expired' : 'Shared issue unavailable'),
    HtmlHead.meta({ name: 'robots', content: 'noindex, nofollow' }),
  ],
  view: (html) =>
    html.main
      .class('share-page share-problem')
      .children(
        html.h1.children(html.props.missing ? 'Link not found or expired' : 'Something went wrong'),
        html.p.children(
          html.props.missing
            ? 'This share link may have expired or the URL is incorrect.'
            : 'Unable to load the shared issue. Please try again later.',
        ),
        html.a.attr('href', '/').children('← Go to Projektor'),
      ),
})
