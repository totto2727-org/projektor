import { Schema, String } from 'effect'

import { MAX_BULK_FEEDBACK_COUNT } from '#contracts/feedback-limits.ts'
import {
  FeedbackRows,
  FeedbackSource,
  FeedbackSources,
  FeedbackSummaries,
  FeedbackSummary,
} from '#contracts/feedback-results.ts'
import { FeedbackIdentifier, StatusFields } from '#contracts/web-schemas/feedback.ts'
import { issueUrl } from '@/features/issues/utils/issue-url.ts'

export const FEEDBACK_PATH = '/feedback'
export const FEEDBACK_DETAIL_PATH = '/feedback/:sourceId'
export const FEEDBACK_REVIEW_PATH = '/feedback/:sourceId/review'
export const FEEDBACK_BATCH_REVIEW_PATH = '/feedback/:sourceId/review-selected'
export const BATCH_REVIEW_FORM_ID = 'feedback-batch-review'
export const FEEDBACK_BATCH_CONVERT_PATH = '/feedback/:sourceId/convert-selected'
export const BATCH_CONVERT_FORM_ID = 'feedback-batch-convert'
export const FEEDBACK_CREATE_SOURCE_PATH = '/feedback/new'
export const FEEDBACK_MANAGE_SOURCE_PATH = '/feedback/:sourceId/manage'
export const FEEDBACK_CONVERT_PATH = '/feedback/:sourceId/convert'
export const HTTP_SEE_OTHER = 303

export const FeedbackProjectSchema = Schema.Struct({ workspaceSlug: Schema.String, projectId: Schema.String })
export type FeedbackProject = typeof FeedbackProjectSchema.Type
const FeedbackStatusSchema = StatusFields.fields.status
export type FeedbackStatus = typeof FeedbackStatusSchema.Type

export const FeedbackIndexProps = Schema.Struct({
  project: FeedbackProjectSchema,
  sources: FeedbackSources,
  summaries: FeedbackSummaries,
  canManage: Schema.Boolean,
})
export const FeedbackDetailProps = Schema.Struct({
  project: FeedbackProjectSchema,
  source: FeedbackSource,
  sources: FeedbackSources,
  rows: FeedbackRows,
  summary: Schema.optionalKey(FeedbackSummary),
  status: FeedbackStatusSchema,
  canTriage: Schema.Boolean,
})
const MAX_FEEDBACK_ID_LENGTH = 200
const MIN_REVIEW_COUNT = 1
export const MIN_CONVERT_COUNT = 2
const BoundedFeedbackId = FeedbackIdentifier.check(Schema.isMaxLength(MAX_FEEDBACK_ID_LENGTH))
const SelectedIds = Schema.ArrayEnsure(BoundedFeedbackId).check(
  Schema.isMaxLength(MAX_BULK_FEEDBACK_COUNT),
  Schema.isUnique(),
)
export const NO_SUBMISSIONS = 0
export const FeedbackForm = Schema.Struct({ feedbackId: BoundedFeedbackId })
export const BatchReviewForm = Schema.Struct({
  feedbackIds: SelectedIds.check(Schema.isMinLength(MIN_REVIEW_COUNT)),
  status: FeedbackStatusSchema,
})
export const BatchConvertForm = Schema.Struct({ feedbackIds: SelectedIds.check(Schema.isMinLength(MIN_CONVERT_COUNT)) })
export const PAGE_LAYOUT = 'page-container max-w-4xl space-y-6'
export const OUTLINE_CONTROL = 'rounded-md border border-border px-3 py-2 font-medium hover:bg-surface'

export const feedbackHref = (project: FeedbackProject, path = FEEDBACK_PATH, status: FeedbackStatus = ''): string => {
  const query = new URLSearchParams({ workspace: project.workspaceSlug, projectId: project.projectId })
  if (String.isNonEmpty(status)) {
    query.set('status', status)
  }
  return `${path}?${query}`
}

export const sourcePath = (sourceId: string): string => `${FEEDBACK_PATH}/${encodeURIComponent(sourceId)}`

export const batchReviewHref = (project: FeedbackProject, sourceId: string): string =>
  feedbackHref(project, `${sourcePath(sourceId)}/review-selected`)

export const batchConvertHref = (project: FeedbackProject, sourceId: string): string =>
  feedbackHref(project, `${sourcePath(sourceId)}/convert-selected`)

export const linkedIssueHref = (project: FeedbackProject, issueId: string): string =>
  issueUrl({ id: issueId, number: 0, title: '' }, project.workspaceSlug)
