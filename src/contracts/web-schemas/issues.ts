import { Schema } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { structInOrder } from '#contracts/ordered-schema.ts'
import { ReviewStatusSchema, ReviewTargetSchema } from '#contracts/review-targets.ts'
import type { Issue as ListIssue, TaskStatus } from '@/features/issues/components/board-utils.ts'
import type {
  Attachment,
  Comment,
  IssueData,
  IssueLink,
  Member,
  TaskType,
} from '@/features/issues/components/issue-detail-helpers.ts'

export type Issue = IssueData & ListIssue
export type {
  Attachment,
  Comment,
  IssueLink,
  Member,
  TaskType,
} from '@/features/issues/components/issue-detail-helpers.ts'
export type { TaskStatus as Status } from '@/features/issues/components/board-utils.ts'
export interface IssuePage {
  items: Issue[]
  nextCursor?: string | number | null
  total?: number | null
}
const nullable = Schema.NullOr(Schema.String)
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
  ['byStatus', Schema.optional(Schema.Record(Schema.String, Schema.Number))],
])
export const IssueSchema = structInOrder([
  ['id', Schema.String],
  ['number', Schema.Number],
  ['title', Schema.String],
  ['body', Schema.optional(nullable)],
  ['priority', Schema.String],
  ['project_id', nullable],
  ['project_key', nullable],
  ['project_name', nullable],
  ['status_id', nullable],
  ['status_key', nullable],
  ['status_name', nullable],
  ['status_category', nullable],
  ['type_id', Schema.optional(nullable)],
  ['type_key', nullable],
  ['type_name', nullable],
  ['parent_id', nullable],
  ['assignee_id', nullable],
  // The listIssues query joins users, while getIssue intentionally omits this list-only alias.
  ['assignee_name', Schema.optional(nullable)],
  ['sprint_id', Schema.optional(nullable)],
  ['created_at', Schema.Number],
  ['updated_at', Schema.Number],
  ['reviewTargets', Schema.Array(ReviewTargetSchema)],
  ['customFields', Schema.optional(Schema.Array(field))],
  ['rollup', Schema.optional(IssueRollupSchema)],
])
/**
 * Normalize a decoded issue after the native loader validates its concrete schema.
 *
 * @param {typeof IssueSchema.Type} dto The validated issue response.
 * @returns {Issue} An issue with explicit nullable fields and copied nested records for page consumers.
 */
export const normalizeIssue = function normalizeIssue(dto: typeof IssueSchema.Type): Issue {
  return {
    ...dto,
    ...fieldsInOrder([
      // oxlint-disable-next-line unicorn/no-null -- The page loader emits this nullable field even for older responses that omit it.
      ['body', dto.body ?? null],
      // oxlint-disable-next-line unicorn/no-null -- The page loader emits this nullable field even for older responses that omit it.
      ['assignee_name', dto.assignee_name ?? null],
      // oxlint-disable-next-line unicorn/no-null -- The page loader emits this nullable field even for older responses that omit it.
      ['type_id', dto.type_id ?? null],
      // oxlint-disable-next-line unicorn/no-null -- The page loader emits this nullable field even for older responses that omit it.
      ['sprint_id', dto.sprint_id ?? null],
      ['customFields', dto.customFields?.map((entry) => ({ ...entry })) ?? []],
      ['reviewTargets', dto.reviewTargets.map((entry) => ({ ...entry }))],
      ['rollup', dto.rollup ? { ...dto.rollup, byStatus: { ...dto.rollup.byStatus } } : undefined],
    ]),
  }
}

const IssuePageCursorSchema = Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))
export const IssuePageSchema = Schema.Struct({
  items: Schema.Array(IssueSchema),
  nextCursor: Schema.optional(IssuePageCursorSchema),
  total: Schema.optional(Schema.NullOr(Schema.Number)),
})
export const normalizeIssuePage = function normalizeIssuePage(dto: typeof IssuePageSchema.Type): IssuePage {
  return { ...dto, items: dto.items.map(normalizeIssue) }
}
export const StatusSchema = structInOrder([
  ['id', Schema.String],
  ['key', Schema.String],
  ['name', Schema.String],
  ['category', Schema.String],
  ['color', Schema.optional(nullable)],
])
export const StatusesSchema = Schema.Array(StatusSchema)
export const normalizeStatuses = function normalizeStatuses(dto: typeof StatusesSchema.Type): TaskStatus[] {
  // oxlint-disable-next-line unicorn/no-null -- The page loader emits this nullable field even for older responses that omit it.
  return dto.map((entry) => ({ ...entry, color: entry.color ?? null }))
}
export const TaskTypeSchema = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  name: Schema.String,
})
export const TaskTypesSchema = Schema.Array(TaskTypeSchema)
export const normalizeTaskTypes = function normalizeTaskTypes(dto: typeof TaskTypesSchema.Type): TaskType[] {
  return dto.map((entry) => ({ ...entry }))
}
export const CommentSchema = structInOrder([
  ['id', Schema.String],
  ['body', Schema.String],
  ['author_id', Schema.optional(nullable)],
  ['author_name', Schema.optional(nullable)],
  ['author_email', Schema.optional(Schema.String)],
  ['created_at', Schema.Number],
])
export const CommentsSchema = Schema.Array(CommentSchema)
export const normalizeComments = function normalizeComments(dto: typeof CommentsSchema.Type): Comment[] {
  return dto.map((entry) => ({
    ...entry,
    ...fieldsInOrder([
      ['author_id', entry.author_id ?? ''],
      ['author_name', entry.author_name ?? 'Unknown user'],
      ['author_email', entry.author_email ?? ''],
    ]),
  }))
}
export const IssueLinkSchema = structInOrder([
  ['id', Schema.String],
  ['type', Schema.Literals(['blocks', 'blocked_by', 'relates_to', 'duplicates'])],
  ['linkedIssueId', Schema.String],
  ['linkedIssueTitle', Schema.String],
  ['linkedIssueNumber', Schema.Number],
  ['linkedIssueProjectKey', Schema.String],
  ['linkedIssueStatusCategory', Schema.String],
  ['createdById', Schema.optional(Schema.String)],
  ['createdAt', Schema.optional(Schema.Number)],
])
export const LinksSchema = Schema.Array(IssueLinkSchema)
const UNKNOWN_LINK_CREATION_TIME = 0

export const normalizeLinks = function normalizeLinks(dto: typeof LinksSchema.Type): IssueLink[] {
  return dto.map((entry) => ({
    ...entry,
    ...fieldsInOrder([
      ['createdById', entry.createdById ?? ''],
      ['createdAt', entry.createdAt ?? UNKNOWN_LINK_CREATION_TIME],
    ]),
  }))
}

const WikiAttachmentPageSchema = Schema.Struct({ id: Schema.String, title: Schema.String, url: Schema.String })
export const AttachmentSchema = structInOrder([
  ['id', Schema.String],
  ['kind', Schema.optional(Schema.Literals(['file', 'wiki_ref', 'url']))],
  ['filename', Schema.String],
  ['contentType', Schema.String],
  ['size', Schema.Number],
  ['createdAt', Schema.Number],
  ['reviewStatus', Schema.NullOr(ReviewStatusSchema)],
  ['url', Schema.optional(nullable)],
  ['wikiPage', Schema.optional(Schema.NullOr(WikiAttachmentPageSchema))],
])
export const AttachmentsSchema = Schema.Array(AttachmentSchema)
export const normalizeAttachments = function normalizeAttachments(dto: typeof AttachmentsSchema.Type): Attachment[] {
  return dto.map((entry) => ({
    ...entry,
    kind: entry.kind ?? 'file',
    // oxlint-disable-next-line unicorn/no-null -- The page loader emits this nullable field even for older responses that omit it.
    url: entry.url ?? null,
    // oxlint-disable-next-line unicorn/no-null -- The page loader emits this nullable field even for older responses that omit it.
    wikiPage: entry.wikiPage ? { ...entry.wikiPage } : null,
  }))
}
export const MemberSchema = structInOrder([
  ['id', Schema.String],
  ['name', nullable],
  ['email', Schema.String],
])
export const MembersSchema = Schema.Struct({ members: Schema.Array(MemberSchema) })
export const normalizeMembers = function normalizeMembers(dto: typeof MembersSchema.Type): { members: Member[] } {
  return { members: dto.members.map((entry) => ({ ...entry })) }
}
