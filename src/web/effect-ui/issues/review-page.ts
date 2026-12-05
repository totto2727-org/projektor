import { Array, Predicate, Schema } from 'effect'
import type { View } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'

import { MAX_ISSUE_COMMENT_LENGTH } from '#contracts/issue-limits.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { REVIEW_STATUSES } from '#contracts/review-targets.ts'
import { AttachmentSchema, AttachmentsSchema, IssueSchema } from '#contracts/web-schemas/issues.ts'

import { issueHref } from './data.ts'
import { REVIEW_FOCUS, REVIEW_NOTE_PATH, REVIEW_STATUS_PATH, ReviewIdentity, reviewHref } from './review-contract.ts'
import { issueControl, issueSubmit } from './styles.ts'

const noTargets = '表示するレビュー対象はありません。'
const statusLabels = {
  fixing: '修正中',
  in_review: 'レビュー中',
  changes_requested: '要修正',
  done: '完了',
}

const targetHref = (attachment: typeof AttachmentSchema.Type, workspaceSlug: string): string | undefined => {
  if (attachment.kind === 'url') {
    const url = isNonEmptyText(attachment.url) ? URL.parse(attachment.url) : undefined
    return url?.protocol === 'https:' || url?.protocol === 'http:' ? url.href : undefined
  }
  const query = new URLSearchParams({ workspace: workspaceSlug })
  return `/api/files/${encodeURIComponent(attachment.id)}?${query}`
}

const ReviewTarget = Html.component({
  name: 'ProjektorIssueReviewTarget',
  props: ReviewIdentity.mapFields((fields) => ({ ...fields, attachment: AttachmentSchema, canEdit: Schema.Boolean })),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { attachment, workspaceSlug, projectId, issueId, canEdit } = html.props
    const { id, filename, reviewStatus } = attachment
    const name = isNonEmptyText(filename) ? filename : 'Attachment'
    const href = targetHref(attachment, workspaceSlug)
    const target = isNonEmptyText(href)
      ? html.a.class('break-words underline').attr('href', href).children(name)
      : html.span.class('break-words').children(name)
    const state = html.span.class('text-text-muted').children(reviewStatus ? statusLabels[reviewStatus] : '対象外')
    const fields = [
      html.input.attrs({ type: 'hidden', name: 'workspaceSlug', value: workspaceSlug }),
      html.input.attrs({ type: 'hidden', name: 'projectId', value: projectId }),
      html.input.attrs({ type: 'hidden', name: 'issueId', value: issueId }),
      html.input.attrs({ type: 'hidden', name: 'attachmentId', value: id }),
    ]
    const statusOptions = REVIEW_STATUSES.map((status) =>
      html.option
        .key(status)
        .attr('value', status)
        .selected(status === reviewStatus)
        .children(statusLabels[status]),
    )
    const select = html.select.class(issueControl).attr('name', 'status').children(statusOptions)
    const statusField = html.label.class('grid gap-1').children(`${name}のレビューステータス`, select)
    const save = Button(html, { props: { type: 'submit' } })
      .class(issueSubmit)
      .children('Save status')
    const toggleStatus = Predicate.isNullish(reviewStatus) ? 'fixing' : 'clear'
    const toggle = Button(html, { props: { type: 'submit' } })
      .class(issueSubmit)
      .children(toggleStatus === 'fixing' ? 'Select for review' : 'Remove from review')
    const selectedStatus = html.input.attrs({ type: 'hidden', name: 'status', value: toggleStatus })
    const toggleForm = html.form
      .attrs({ method: 'post', action: REVIEW_STATUS_PATH, 'aria-label': `Review target selection: ${name}` })
      .children(fields, selectedStatus, toggle)
    const editor = html.form
      .class('flex flex-wrap items-end gap-2')
      .attrs({ method: 'post', action: REVIEW_STATUS_PATH, 'aria-label': `Review status: ${name}` })
      .children(fields, statusField, save)
    const controls = canEdit
      ? html.div.class('flex flex-wrap items-end gap-3').children(reviewStatus ? editor : undefined, toggleForm)
      : undefined
    return html.div.class('grid min-w-0 gap-2 rounded-md border border-border p-3').children(target, state, controls)
  },
})

const ReviewNote = Html.component({
  name: 'ProjektorIssueReviewNote',
  props: ReviewIdentity,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { workspaceSlug, projectId, issueId } = html.props
    const fields = [
      html.input.attrs({ type: 'hidden', name: 'workspaceSlug', value: workspaceSlug }),
      html.input.attrs({ type: 'hidden', name: 'projectId', value: projectId }),
      html.input.attrs({ type: 'hidden', name: 'issueId', value: issueId }),
    ]
    const input = html.textarea
      .class(issueControl)
      .attrs({ name: 'body', required: '', maxlength: String(MAX_ISSUE_COMMENT_LENGTH) })
    const field = html.label.class('grid gap-1').children('Review note', input)
    const explanation = html.p.class('text-sm text-text-muted').children('The note appears in the issue comments.')
    const submit = Button(html, { props: { type: 'submit' } })
      .class(issueSubmit)
      .children('Add review note')
    return html.form
      .class('grid gap-2')
      .attrs({ method: 'post', action: REVIEW_NOTE_PATH, 'aria-label': 'Add review note' })
      .children(fields, field, explanation, submit)
  },
})

export const ReviewTargets = Html.component({
  name: 'ProjektorIssueReviewTargets',
  props: Schema.Struct({
    attachments: AttachmentsSchema,
    canEdit: Schema.Boolean,
    focused: Schema.Boolean,
    issue: IssueSchema,
    projectId: Schema.String,
    workspaceSlug: Schema.String,
  }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { attachments, canEdit, focused, issue, projectId, workspaceSlug } = html.props
    const identity = { workspaceSlug, projectId, issueId: issue.id }
    const target = { ...issue, workspaceSlug }
    const eligible = attachments.filter(({ kind }) => kind === 'file' || kind === 'url')
    const active = eligible
      .filter(({ reviewStatus }) => Predicate.isNotNullish(reviewStatus) && reviewStatus !== 'done')
      .toSorted((left, right) => {
        const priority = Number(right.reviewStatus === 'in_review') - Number(left.reviewStatus === 'in_review')
        return priority || left.createdAt - right.createdAt || left.id.localeCompare(right.id, 'en')
      })
    const available = eligible.filter(({ reviewStatus }) => Predicate.isNullish(reviewStatus))
    const waiting = active.filter(({ reviewStatus }) => reviewStatus === 'in_review').length
    const rows = (items: typeof eligible, label: string): View.Content<never> => {
      const cards = items.map((attachment) => {
        const row = ReviewTarget(html, { key: attachment.id, props: { ...identity, attachment, canEdit } })
        return html.li.key(attachment.id).children(row)
      })
      return html.ul.class('grid gap-2').attr('aria-label', label).children(cards)
    }
    const title = html.h2.class('text-lg font-semibold').children(`レビュー対象 (${active.length})`)
    const focus = html.a
      .class('underline')
      .attr('href', focused ? issueHref(target) : reviewHref(target))
      .children(focused ? '課題全体に戻る' : 'レビュー対象に集中')
    const status = html.p.children(waiting ? `レビュー待ち: ${waiting}件` : '現在レビューが必要な対象はありません')
    const targets = Array.isArrayEmpty(active) ? html.p.children(noTargets) : rows(active, '選択済みのレビュー対象')
    const summary = html.summary.class('cursor-pointer').children(`レビュー対象を選択 (${available.length})`)
    const picker = html.details.class('space-y-2').children(summary, rows(available, '選択できる添付ファイルとURL'))
    const pickerState = focused ? picker : picker.attr('open', '')
    const selectionHelp = html.p
      .class('text-sm text-text-muted')
      .children('添付ファイルとURLから必要な対象だけを選択してください。選択すると「修正中」から始まります。')
    const availableTargets = canEdit && Array.isArrayNonEmpty(available) ? [selectionHelp, pickerState] : undefined
    const note = canEdit ? ReviewNote(html, { props: identity }) : undefined
    return html.section
      .class('grid gap-3')
      .attrs({ id: REVIEW_FOCUS, 'aria-label': 'レビュー対象' })
      .children(
        html.header.class('flex flex-wrap items-center justify-between gap-2').children(title, focus),
        status,
        targets,
        availableTargets,
        note,
      )
  },
})
