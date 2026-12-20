import { Schema } from 'effect'

import { structInOrder } from '#contracts/ordered-schema.ts'
import { MAX_PROJECT_DESCRIPTION_LENGTH, MAX_PROJECT_NAME_LENGTH } from '#contracts/project-limits.ts'

const MIN_NON_EMPTY_LENGTH = 1

const NonEmptyString = Schema.String.check(Schema.isMinLength(MIN_NON_EMPTY_LENGTH))
// Keep the project-key check at runtime and preserve the existing schema output.
const ProjectKey = Schema.String.check(
  Schema.makeFilter((key) => /^[A-Z][A-Z0-9]{0,9}$/u.test(key), {
    expected: 'a string matching the RegExp ^[A-Z][A-Z0-9]{0,9}$',
  }),
)
const ProjectName = Schema.String.check(
  Schema.isMinLength(MIN_NON_EMPTY_LENGTH),
  Schema.isMaxLength(MAX_PROJECT_NAME_LENGTH),
)
const ProjectDescription = Schema.String.check(Schema.isMaxLength(MAX_PROJECT_DESCRIPTION_LENGTH))

/** Shared by the New project form and its typed ServerFn input. */
export const CreateProjectInputSchema = structInOrder([
  ['workspaceSlug', NonEmptyString],
  ['name', ProjectName],
  ['key', ProjectKey],
  ['description', ProjectDescription],
])
export type CreateProjectInput = typeof CreateProjectInputSchema.Type

/** Shared by the description editor and its typed ServerFn input. */
export const UpdateDescriptionInputSchema = structInOrder([
  ['workspaceSlug', NonEmptyString],
  ['projectId', NonEmptyString],
  ['description', ProjectDescription],
])
export type UpdateDescriptionInput = typeof UpdateDescriptionInputSchema.Type

export const ArchiveProjectInputSchema = structInOrder([
  ['workspaceSlug', NonEmptyString],
  ['projectId', NonEmptyString],
  ['operation', Schema.Literals(['archive', 'restore'])],
])

export const CreatedProjectSchema = structInOrder([
  ['id', NonEmptyString],
  ['name', Schema.String],
  ['key', NonEmptyString],
  ['slug', NonEmptyString],
])
export type CreatedProject = typeof CreatedProjectSchema.Type

export const ProjectMutationResultSchema = Schema.Struct({ ok: Schema.Boolean })

export const ProjectSummarySchema = structInOrder([
  ['id', NonEmptyString],
  ['name', Schema.String],
  ['key', NonEmptyString],
  ['slug', Schema.optionalKey(Schema.String)],
  ['description', Schema.optionalKey(Schema.String)],
  ['workspace_id', NonEmptyString],
  ['workspace_name', Schema.String],
  ['workspace_slug', NonEmptyString],
  ['open_issue_count', Schema.Number],
  ['backlog_issue_count', Schema.Number],
  ['archived_at', Schema.optionalKey(Schema.Number)],
  ['created_at', Schema.Number],
  ['updated_at', Schema.Number],
])
export type ProjectSummary = typeof ProjectSummarySchema.Type
export const ProjectSummariesSchema = Schema.Array(ProjectSummarySchema)

export const ProjectSchema = structInOrder([
  ['id', NonEmptyString],
  ['name', Schema.String],
  ['key', NonEmptyString],
  ['slug', Schema.optionalKey(Schema.String)],
  ['description', Schema.optionalKey(Schema.String)],
  ['archivedAt', Schema.optionalKey(Schema.Number)],
  ['workspaceId', NonEmptyString],
  ['createdAt', Schema.Number],
  ['updatedAt', Schema.Number],
])
export type Project = typeof ProjectSchema.Type

export const RecentIssueSchema = structInOrder([
  ['id', NonEmptyString],
  ['number', Schema.Number],
  ['title', Schema.String],
  ['project_key', Schema.optionalKey(Schema.String)],
  ['status_name', Schema.optionalKey(Schema.String)],
  ['status_key', Schema.optionalKey(Schema.String)],
  ['status_category', Schema.optionalKey(Schema.String)],
  ['updated_at', Schema.Number],
])
export type RecentIssue = typeof RecentIssueSchema.Type

export const RecentIssuesResponseSchema = Schema.Struct({ items: Schema.Array(RecentIssueSchema) })
export const RecentWikiPageSchema = Schema.Struct({
  id: NonEmptyString,
  slug: NonEmptyString,
  title: Schema.String,
  updated_at: Schema.Number,
})
export type RecentWikiPage = typeof RecentWikiPageSchema.Type

export const ThroughputPointSchema = Schema.Struct({
  bucketStart: Schema.String,
  count: Schema.Number,
})
export const CfdPointSchema = structInOrder([
  ['bucketStart', Schema.String],
  ['backlogTodo', Schema.Number],
  ['inProgress', Schema.Number],
  ['inReview', Schema.Number],
  ['done', Schema.Number],
])
export const FlowMetricsSchema = structInOrder([
  ['throughputOverTime', Schema.Array(ThroughputPointSchema)],
  ['cfdOverTime', Schema.Array(CfdPointSchema)],
])
export type FlowMetrics = typeof FlowMetricsSchema.Type

export const RecentWikiPagesSchema = Schema.Array(RecentWikiPageSchema)
export const ProjectOverviewSchema = structInOrder([
  ['project', ProjectSchema],
  ['issues', Schema.Array(RecentIssueSchema)],
  ['wiki', RecentWikiPagesSchema],
  ['flow', FlowMetricsSchema],
])
