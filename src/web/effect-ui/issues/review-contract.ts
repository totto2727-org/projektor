import { Schema, Struct } from 'effect'

import { REVIEW_STATUSES } from '#contracts/review-targets.ts'

import { AddCommentForm } from './contract.ts'
import { issueHref } from './data.ts'
import type { IssueLinkIdentity } from './data.ts'

export const REVIEW_FOCUS = 'review-targets'
export const REVIEW_STATUS_PATH = '/issues/review/status'
export const REVIEW_NOTE_PATH = '/issues/review/note'

export const ReviewIdentity = AddCommentForm.mapFields(Struct.pick(['workspaceSlug', 'projectId', 'issueId']))
export const ReviewStatusForm = ReviewIdentity.mapFields((fields) => ({
  ...fields,
  attachmentId: Schema.NonEmptyString,
  status: Schema.Literals(['clear', ...REVIEW_STATUSES]),
}))

export const reviewHref = (target: IssueLinkIdentity): string => {
  const url = new URL(issueHref(target), 'https://projektor.invalid')
  url.searchParams.set('tab', REVIEW_FOCUS)
  return `${url.pathname}${url.search}#${REVIEW_FOCUS}`
}
