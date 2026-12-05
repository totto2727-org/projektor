import { Array, Predicate, Schema, String } from 'effect'
import { Head } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { Feedback } from '#contracts/web-schemas/feedback.ts'
import { formatTimestamp } from '@/features/timestamp.ts'

import {
  EMPTY_MODEL,
  FeedbackDetailProps,
  FeedbackProjectSchema,
  NO_SUBMISSIONS,
  OUTLINE_CONTROL,
  PAGE_LAYOUT,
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
const filterStatuses = ['', 'new', 'reviewed', 'actioned'] satisfies FeedbackStatus[]

const FeedbackRow = Html.component({
  name: 'ProjektorFeedbackRow',
  props: Schema.Struct({ row: Feedback, project: FeedbackProjectSchema, canTriage: Schema.Boolean }),
  model: EMPTY_MODEL,
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  view: (html) => {
    const { row, project, canTriage } = html.props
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
    const review = canTriage && row.status === 'new' ? form('review', 'Mark reviewed') : undefined
    const convert =
      canTriage && (row.status === 'new' || row.status === 'reviewed') && !isNonEmptyText(row.linkedIssueId)
        ? form('convert', 'Convert to issue')
        : undefined
    const actions = html.div.class('flex flex-wrap gap-2').children(issue, review, convert)
    const body = html.p.class('break-words whitespace-pre-wrap').children(row.body ?? 'No written feedback.')
    const article = html.article
      .class('space-y-2')
      .children(
        html.h3.class('font-semibold').children(status, rating),
        html.p.class('text-sm text-text-muted').children(metadata),
        body,
        sourceUrl,
        actions,
      )
    return html.li.class('space-y-3 rounded-md border border-border p-4').children(article)
  },
})

export const FeedbackDetailPage = Html.component({
  name: 'ProjektorFeedbackDetail',
  props: FeedbackDetailProps,
  model: EMPTY_MODEL,
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  head: ({ props }) => [Head.title(`${props.source.name} · Feedback · Projektor`), HtmlHead.lang('en')],
  view: (html) => {
    const { project, source, rows, summary, status, canTriage } = html.props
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
    const items = rows.map((row) => FeedbackRow(html, { key: row.id, props: { row, project, canTriage } }))
    const versions = (summary?.versions ?? []).map((version) =>
      html.li
        .key(version.appVersion ?? 'unknown')
        .children(
          `${version.appVersion ?? 'Unknown version'}: ${version.totalCount} submissions, ${version.withCommentCount} with comments`,
        ),
    )
    const versionSummary = Array.isReadonlyArrayNonEmpty(versions)
      ? html.details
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
        canTriage ? ManageSource(html, { props: { project, source } }) : undefined,
        versionSummary,
        html.section
          .class('space-y-3')
          .children(html.h2.class('text-lg font-semibold').children('Submissions'), filter, submissions),
      )
  },
})
