import { Schema, String } from 'effect'

import {
  FeedbackIdentifier,
  Rows,
  Source,
  StatusFields,
  Summary,
  Summaries,
  Sources,
} from '#contracts/web-schemas/feedback.ts'
import { issueUrl } from '@/features/issues/utils/issue-url.ts'

export const FEEDBACK_PATH = '/feedback'
export const FEEDBACK_DETAIL_PATH = '/feedback/:sourceId'
export const FEEDBACK_REVIEW_PATH = '/feedback/:sourceId/review'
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
  sources: Sources,
  summaries: Summaries,
  canManage: Schema.Boolean,
})
export const FeedbackDetailProps = Schema.Struct({
  project: FeedbackProjectSchema,
  source: Source,
  rows: Rows,
  summary: Schema.NullOr(Summary),
  status: FeedbackStatusSchema,
  canTriage: Schema.Boolean,
})
const MAX_FEEDBACK_ID_LENGTH = 200
export const NO_SUBMISSIONS = 0
export const FeedbackForm = Schema.Struct({
  feedbackId: FeedbackIdentifier.check(Schema.isMaxLength(MAX_FEEDBACK_ID_LENGTH)),
})
export const EMPTY_MODEL = Schema.Struct({})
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

export const linkedIssueHref = (project: FeedbackProject, issueId: string): string =>
  issueUrl({ id: issueId, number: 0, title: '' }, project.workspaceSlug)
