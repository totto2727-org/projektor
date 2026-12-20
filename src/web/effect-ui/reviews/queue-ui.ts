import { Array, Option, Predicate, Schema } from 'effect'
import { Html } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'

import { firstNonEmptyText } from '#contracts/non-empty-text.ts'
import { ReviewFilterSchema, ReviewTargetSchema } from '#contracts/review-targets.ts'
import type { ReviewFilter, ReviewStatus } from '#contracts/review-targets.ts'
import { ISSUES_PATH } from '@/effect-ui/issues/contract.ts'
import { reviewHref } from '@/effect-ui/issues/review-contract.ts'
import { issueControl, issueSubmit } from '@/effect-ui/issues/styles.ts'

const tabs = [
  { label: 'All issues' },
  { review: 'in_review', label: 'レビュー中' },
  { review: 'fixing', label: '修正中' },
  { review: 'changes_requested', label: '要修正' },
  { review: 'active', label: '未完了の対象' },
] satisfies { review?: ReviewFilter; label: string }[]

const reviewStatusLabel = {
  in_review: 'レビュー中',
  fixing: '修正中',
  changes_requested: '要修正',
  done: '完了',
} satisfies Record<ReviewStatus, string>
const VISIBLE_TARGET_COUNT = 1

export const ReviewQueueProps = Schema.Struct({
  workspaceSlug: Schema.String,
  project: Schema.optional(Schema.Struct({ key: Schema.String, name: Schema.String })),
  params: Schema.String,
  review: Schema.optional(ReviewFilterSchema),
  nextCursor: Schema.optionalKey(Schema.String),
})

const listHref = (query: URLSearchParams): string => `${ISSUES_PATH}?${query}`

const QueryFields = Html.component({
  name: 'ProjektorReviewQueryFields',
  props: Schema.Struct({ params: Schema.String }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const fields = [...new URLSearchParams(html.props.params)]
    return html.div
      .attr('hidden', '')
      .children(
        fields.map(([name, value], index) => html.input.key(`${name}:${index}`).attrs({ type: 'hidden', name, value })),
      )
  },
})

export const ReviewQueueNavigation = Html.component({
  name: 'ProjektorReviewQueueNavigation',
  props: ReviewQueueProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { workspaceSlug, project, review, params } = html.props
    const query = new URLSearchParams(params)
    query.set('workspace', workspaceSlug)
    query.delete('cursor')
    const scopeLabel = project ? `${project.key} · ${project.name}` : 'アクセスできる全プロジェクト'
    const scope = html.p.class('text-sm font-medium').children(`表示範囲: ${scopeLabel}`)
    const allProjects = project
      ? html.a
          .class('inline-flex min-h-[44px] items-center text-sm text-accent underline')
          .attr('href', listHref(new URLSearchParams({ workspace: workspaceSlug, review: 'in_review', view: 'list' })))
          .children('全プロジェクトのレビュー')
      : undefined
    const links = tabs.map(({ label, review: value }) => {
      const next = new URLSearchParams(query)
      if (value) {
        next.set('review', value)
        next.set('view', 'list')
      } else {
        next.delete('review')
      }
      const active = value === review
      return html.a
        .key(label)
        .class(
          `inline-flex min-h-[44px] items-center rounded-md border px-3 py-2 text-sm hover:underline ${active ? 'border-accent font-semibold text-accent' : 'border-border text-text-muted'}`,
        )
        .attrs({ href: listHref(next), 'aria-current': active ? 'page' : undefined })
        .children(label)
    })
    const search = query.get('q') ?? ''
    query.delete('q')
    const searchForm = html.form
      .class('flex flex-wrap items-center gap-2')
      .attrs({ method: 'get', action: ISSUES_PATH, role: 'search', 'data-issue-search': '' })
      .children(
        QueryFields(html, { props: { params: query.toString() } }),
        html.input.class(issueControl).attrs({
          type: 'search',
          name: 'q',
          value: search,
          'aria-label': 'Search issues',
          placeholder: 'Search issues',
        }),
        Button(html, { props: { type: 'submit' } })
          .class(issueSubmit)
          .children('Search'),
        search
          ? html.a
              .class('underline')
              .attrs({ href: listHref(query) })
              .children('Clear search')
          : undefined,
      )
    return html.div
      .class('grid min-w-0 gap-2')
      .children(
        html.div.class('flex flex-wrap items-center justify-between gap-2').children(scope, allProjects),
        html.nav.class('flex flex-wrap gap-2').attr('aria-label', 'レビューステータスで課題を絞り込む').children(links),
        searchForm,
      )
  },
})

export const ReviewQueuePagination = Html.component({
  name: 'ProjektorReviewQueuePagination',
  props: ReviewQueueProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { params, workspaceSlug, nextCursor } = html.props
    const query = new URLSearchParams(params)
    const hasCursor = query.has('cursor')
    query.set('workspace', workspaceSlug)
    query.delete('cursor')
    const first = hasCursor ? html.a.class('underline').attr('href', listHref(query)).children('First page') : undefined
    if (Predicate.isNotNullish(nextCursor)) {
      query.set('cursor', nextCursor)
    }
    const next = Predicate.isNotNullish(nextCursor)
      ? html.form.attrs({ method: 'get', action: ISSUES_PATH }).children(
          QueryFields(html, { props: { params: query.toString() } }),
          Button(html, { props: { type: 'submit' } })
            .class(issueSubmit)
            .children('Next page'),
        )
      : undefined
    return html.nav
      .class('flex items-center gap-3')
      .attrs({
        'aria-label': 'Issue pagination',
        hidden: !hasCursor && Predicate.isNullish(nextCursor) ? '' : undefined,
      })
      .children(first, next)
  },
})

export const ReviewTargetsSummary = Html.component({
  name: 'ProjektorReviewTargetsSummary',
  props: Schema.Struct({
    id: Schema.String,
    workspaceSlug: Schema.String,
    number: Schema.Number,
    title: Schema.String,
    project_key: Schema.optionalKey(Schema.String),
    reviewTargets: Schema.Array(ReviewTargetSchema),
  }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const targets = html.props.reviewTargets.filter(({ status }) => status !== 'done')
    const target = targets.find(({ status }) => status === 'in_review') ?? Option.getOrUndefined(Array.head(targets))
    const needsReview = target?.status === 'in_review'
    const label = Predicate.isNotNullish(target)
      ? (firstNonEmptyText(target.filename, target.url) ?? 'File')
      : '対象なし'
    const status = Predicate.isNotNullish(target) ? reviewStatusLabel[target.status] : undefined
    const additional = targets.length > VISIBLE_TARGET_COUNT ? `+${targets.length - VISIBLE_TARGET_COUNT}` : undefined
    const name = `Review targets: ${label}${Predicate.isNotNullish(additional) ? ` ${additional}` : ''}${Predicate.isNotNullish(status) ? ` (${status})` : ''}`
    return html.a
      .class(
        `mt-2 flex max-w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-2 py-1 text-xs hover:underline ${needsReview ? 'border-accent bg-accent/10 text-accent' : 'border-border text-text-muted'}`,
      )
      .attrs({ href: reviewHref(html.props), 'aria-label': name })
      .children(
        html.span.class('font-medium').children('Review targets'),
        html.span.class('max-w-48 truncate').attr('title', label).children(label),
        Predicate.isNotNullish(additional) ? html.span.class('font-semibold').children(additional) : undefined,
        Predicate.isNotNullish(status) ? html.span.children(status) : undefined,
        Predicate.isNotNullish(target) && !needsReview ? html.span.children('レビュー不要') : undefined,
      )
  },
})
