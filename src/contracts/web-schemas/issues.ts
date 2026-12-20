import { Schema } from 'effect'

import { structInOrder } from '#contracts/ordered-schema.ts'
import { ReviewStatusSchema, ReviewTargetSchema } from '#contracts/review-targets.ts'

const optionalText = Schema.optionalKey(Schema.String)
const field = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  type: Schema.String,
  value: Schema.String,
})

const IssueRollupSchema = structInOrder([
  ['done', Schema.Number],
  ['remaining', Schema.Number],
  ['total', Schema.Number],
  ['byStatus', Schema.Record(Schema.String, Schema.Number)],
])
export const IssueSchema = structInOrder([
  ['id', Schema.String],
  ['number', Schema.Number],
  ['title', Schema.String],
  ['body', optionalText],
  ['priority', Schema.String],
  ['project_id', Schema.String],
  ['project_key', optionalText],
  ['project_name', optionalText],
  ['status_id', optionalText],
  ['status_key', optionalText],
  ['status_name', optionalText],
  ['status_category', optionalText],
  ['type_id', optionalText],
  ['type_key', optionalText],
  ['type_name', optionalText],
  ['parent_id', optionalText],
  ['assignee_id', optionalText],
  // The listIssues query joins users, while getIssue intentionally omits this list-only alias.
  ['assignee_name', optionalText],
  ['sprint_id', optionalText],
  ['created_at', Schema.Number],
  ['updated_at', Schema.Number],
  ['reviewTargets', Schema.Array(ReviewTargetSchema)],
  ['customFields', Schema.Array(field)],
  ['rollup', Schema.optionalKey(IssueRollupSchema)],
])
export type Issue = typeof IssueSchema.Type

export const IssuePageSchema = Schema.Struct({
  items: Schema.Array(IssueSchema),
  nextCursor: optionalText,
  total: Schema.optionalKey(Schema.Number),
})
export type IssuePage = typeof IssuePageSchema.Type
export const StatusSchema = structInOrder([
  ['id', Schema.String],
  ['key', Schema.String],
  ['name', Schema.String],
  ['category', Schema.String],
  ['color', optionalText],
])
export type Status = typeof StatusSchema.Type
export const StatusesSchema = Schema.Array(StatusSchema)
export const TaskTypeSchema = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  name: Schema.String,
})
export const TaskTypesSchema = Schema.Array(TaskTypeSchema)
export const CommentSchema = structInOrder([
  ['id', Schema.String],
  ['body', Schema.String],
  ['author_id', Schema.String],
  ['author_name', Schema.String],
  ['author_email', Schema.String],
  ['created_at', Schema.Number],
])
export const CommentsSchema = Schema.Array(CommentSchema)
export type Comment = typeof CommentSchema.Type
export const IssueLinkSchema = structInOrder([
  ['id', Schema.String],
  ['type', Schema.Literals(['blocks', 'blocked_by', 'relates_to', 'duplicates'])],
  ['linkedIssueId', Schema.String],
  ['linkedIssueTitle', Schema.String],
  ['linkedIssueNumber', Schema.Number],
  ['linkedIssueProjectKey', Schema.String],
  ['linkedIssueStatusCategory', Schema.String],
  ['createdById', Schema.String],
  ['createdAt', Schema.Number],
])
export const LinksSchema = Schema.Array(IssueLinkSchema)
export type IssueLink = typeof IssueLinkSchema.Type

const WikiAttachmentPageSchema = Schema.Struct({ id: Schema.String, title: Schema.String, url: Schema.String })
export const AttachmentSchema = structInOrder([
  ['id', Schema.String],
  ['kind', Schema.Literals(['file', 'wiki_ref', 'url'])],
  ['filename', Schema.String],
  ['contentType', Schema.String],
  ['size', Schema.Number],
  ['createdAt', Schema.Number],
  ['reviewStatus', Schema.optionalKey(ReviewStatusSchema)],
  ['url', Schema.optionalKey(Schema.String)],
  ['wikiPage', Schema.optionalKey(WikiAttachmentPageSchema)],
])
export type Attachment = typeof AttachmentSchema.Type
export const AttachmentsSchema = Schema.Array(AttachmentSchema)
export const MemberSchema = structInOrder([
  ['id', Schema.String],
  ['name', Schema.String],
  ['email', Schema.String],
])
