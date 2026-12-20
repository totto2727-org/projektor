import { Array, Predicate, Schema, String } from 'effect'
import { Head } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'

import { Feedback } from '#contracts/feedback-results.ts'
import { hasMultipleItems } from '#contracts/item-count.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { formatTimestamp } from '@/features/timestamp.ts'

import {
  BATCH_CONVERT_FORM_ID,
  BATCH_REVIEW_FORM_ID,
  FeedbackDetailProps,
  FeedbackProjectSchema,
  MIN_CONVERT_COUNT,
  NO_SUBMISSIONS,
  OUTLINE_CONTROL,
  PAGE_LAYOUT,
  batchConvertHref,
  batchReviewHref,
  feedbackHref,
  linkedIssueHref,
  sourcePath,
} from './contract.ts'
import type { FeedbackStatus } from './contract.ts'
import { ManageSource } from './source-page.ts'

const labels = { '': 'All', new: 'New', reviewed: 'Reviewed', actioned: 'Actioned' } satisfies Record<
  FeedbackStatus,
  string
>
const RATING_DECIMAL_PLACES = 1
const filterStatuses = ['', 'new', 'reviewed', 'actioned'] satisfies FeedbackStatus[]
const isConvertible = (row: typeof Feedback.Type): boolean =>
  (row.status === 'new' || row.status === 'reviewed') && !isNonEmptyText(row.linkedIssueId)

const FeedbackRow = Html.component({
  name: 'ProjektorFeedbackRow',
  props: Schema.Struct({
    row: Feedback,
    project: FeedbackProjectSchema,
    canTriage: Schema.Boolean,
    canBatchConvert: Schema.Boolean,
  }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { row, project, canTriage, canBatchConvert } = html.props
    const metadata = [
      row.submitterLabel,
      isNonEmptyText(row.appVersion) ? `Version ${row.appVersion}` : undefined,
      formatTimestamp(row.createdAt),
    ]
      .filter((value) => Predicate.isNotNullish(value))
      .join(' · ')
    const itemPath = sourcePath(row.sourceId)
    const form = (
      operation: 'review' | 'convert',
      label: string,
    ): Html.Element<never, never, Html.EventsOf<'form'>, HTMLFormElement, 'form'> =>
      html.form
        .attr('method', 'post')
        .attr('action', feedbackHref(project, `${itemPath}/${operation}`))
        .children(
          html.input.attr('type', 'hidden').attr('name', 'feedbackId').attr('value', row.id),
          Button(html, { props: { type: 'submit' } })
            .class(OUTLINE_CONTROL)
            .children(label),
        )
    const issue = isNonEmptyText(row.linkedIssueId)
      ? html.a
          .attr('href', linkedIssueHref(project, row.linkedIssueId))
          .class('underline')
          .children('Open linked issue')
      : undefined
    const status = String.capitalize(row.status)
    const rating = Predicate.isNullish(row.rating) ? undefined : ` · Rating ${row.rating}`
    const sourceUrl = isNonEmptyText(row.sourceUrl)
      ? html.p.class('break-all text-sm text-text-muted').children(`Page: ${row.sourceUrl}`)
      : undefined
    const canConvert = canTriage && isConvertible(row)
    const canReview = canConvert && row.status === 'new'
    const review = canReview ? form('review', 'Mark reviewed') : undefined
    const selection = (
      formId: string,
      label: string,
    ): Html.Element<never, never, Html.EventsOf<'label'>, HTMLLabelElement, 'label'> =>
      html.label
        .class('flex items-center gap-2')
        .children(
          html.input.attr('type', 'checkbox').attr('form', formId).attr('name', 'feedbackIds').attr('value', row.id),
          label,
        )
    const convert = canConvert ? form('convert', 'Convert to issue') : undefined
    const actions = html.div.class('flex flex-wrap gap-2').children(issue, review, convert)
    const body = html.p.class('break-words whitespace-pre-wrap').children(row.body ?? 'No written feedback.')
    const article = html.article
      .class('space-y-2')
      .children(
        html.h3.class('font-semibold').children(status, rating),
        html.p.class('text-sm text-text-muted').children(metadata),
        body,
        sourceUrl,
        canReview ? selection(BATCH_REVIEW_FORM_ID, 'Select for batch review') : undefined,
        canConvert && canBatchConvert ? selection(BATCH_CONVERT_FORM_ID, 'Select for batch conversion') : undefined,
        actions,
      )
    return html.li.class('space-y-3 rounded-md border border-border p-4').children(article)
  },
})

const BatchForm = Html.component({
  name: 'ProjektorFeedbackBatchForm',
  props: Schema.Struct({ action: Schema.String, status: Schema.optionalKey(Schema.String) }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { status } = html.props
    const reviewing = Predicate.isNotNullish(status)
    const label = reviewing ? 'Mark selected as reviewed' : 'Convert selected to one issue'
    const filter = reviewing
      ? html.input.attr('type', 'hidden').attr('name', 'status').attr('value', status)
      : undefined
    const submit = Button(html, { props: { type: 'submit' } })
      .class(OUTLINE_CONTROL)
      .children(label)
    return html.form
      .attr('id', reviewing ? BATCH_REVIEW_FORM_ID : BATCH_CONVERT_FORM_ID)
      .attr('aria-label', label)
      .attr('method', 'post')
      .attr('action', html.props.action)
      .class('space-y-2')
      .children(
        filter,
        reviewing ? undefined : html.p.children('Select at least two submissions to combine them into one issue.'),
        submit,
      )
  },
})

export const FeedbackDetailPage = Html.component({
  name: 'ProjektorFeedbackDetail',
  props: FeedbackDetailProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: ({ props }) => [Head.title(`${props.source.name} · Feedback · Projektor`), HtmlHead.lang('en')],
  view: (html) => {
    const { project, source, sources, rows, summary, status, canTriage } = html.props
    const filter = html.nav
      .attr('aria-label', 'Filter feedback by status')
      .class('flex flex-wrap gap-3')
      .children(
        filterStatuses.map((item) => {
          const link = html.a
            .key(item)
            .class(OUTLINE_CONTROL)
            .attr('href', feedbackHref(project, sourcePath(source.id), item))
          return (item === status ? link.attr('aria-current', 'page') : link).children(labels[item])
        }),
      )
    const sourceNavigation = hasMultipleItems(sources)
      ? html.nav
          .attr('aria-label', 'Feedback sources')
          .class('flex flex-wrap gap-3')
          .children(
            sources.map((item) => {
              const link = html.a
                .key(item.id)
                .class('underline')
                .attr('href', feedbackHref(project, sourcePath(item.id)))
              return (item.id === source.id ? link.attr('aria-current', 'page') : link).children(item.name)
            }),
          )
      : undefined
    const canBatchReview = canTriage && rows.some((row) => row.status === 'new' && !isNonEmptyText(row.linkedIssueId))
    const canBatchConvert = canTriage && rows.filter((row) => isConvertible(row)).length >= MIN_CONVERT_COUNT
    const review = canBatchReview
      ? BatchForm(html, { key: BATCH_REVIEW_FORM_ID, props: { action: batchReviewHref(project, source.id), status } })
      : undefined
    const convert = canBatchConvert
      ? BatchForm(html, { key: BATCH_CONVERT_FORM_ID, props: { action: batchConvertHref(project, source.id) } })
      : undefined
    const items = rows.map((row) =>
      FeedbackRow(html, { key: row.id, props: { row, project, canTriage, canBatchConvert } }),
    )
    const versions = (summary?.versions ?? []).map((version) => {
      const thumbs = Predicate.isNullish(version.thumbsUpPct)
        ? undefined
        : `${version.thumbsUpPct}% positive thumbs ratings`
      const stars = Predicate.isNullish(version.avgFiveStar)
        ? undefined
        : `${version.avgFiveStar.toFixed(RATING_DECIMAL_PLACES)} / 5 average rating`
      const score = [thumbs, stars].filter((value) => Predicate.isNotNullish(value)).join(' · ')
      return html.li
        .key(version.appVersion ?? '')
        .children(
          `${version.appVersion ?? 'Unknown version'}: ${version.totalCount} submissions, ${version.withCommentCount} with comments`,
          isNonEmptyText(score) ? ` · ${score}` : undefined,
        )
    })
    const versionSummary = Array.isReadonlyArrayNonEmpty(versions)
      ? html.details
          .attr('id', 'feedback-version-summary')
          .class('space-y-2')
          .children(
            html.summary.class('cursor-pointer').children('Submissions by version'),
            html.ul.class('list-disc pl-5').children(versions),
          )
      : undefined
    const heading = html.header
      .class('space-y-2')
      .children(
        html.h1.class('text-2xl font-bold').children(source.name),
        isNonEmptyText(source.description) ? html.p.children(source.description) : undefined,
        html.p.class('text-sm text-text-muted').children(`${summary?.totalCount ?? NO_SUBMISSIONS} total submissions`),
      )
    const submissions = Array.isReadonlyArrayNonEmpty(items)
      ? html.ul.class('space-y-3').children(items)
      : html.p.children('No submissions match this status.')
    return html.main
      .class(PAGE_LAYOUT)
      .children(
        html.a.attr('href', feedbackHref(project)).class('underline').children('Back to feedback sources'),
        heading,
        sourceNavigation,
        canTriage ? ManageSource(html, { props: { project, source } }) : undefined,
        versionSummary,
        html.section
          .class('space-y-3')
          .children(
            html.h2.class('text-lg font-semibold').children('Submissions'),
            filter,
            submissions,
            review,
            convert,
          ),
      )
  },
})
