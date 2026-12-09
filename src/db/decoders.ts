import { Effect, Predicate, Schema } from 'effect'

import type { WorkspaceBrand } from '#db'
import { DataQueryError } from '#services/errors.ts'

export const WorkspaceRoleSchema = Schema.Literals(['owner', 'admin', 'member', 'viewer'])
export type WorkspaceRole = Schema.Schema.Type<typeof WorkspaceRoleSchema>

export const ProjectRoleSchema = Schema.Literals(['viewer', 'member', 'admin'])
export type ProjectRole = Schema.Schema.Type<typeof ProjectRoleSchema>

export const StatusCategorySchema = Schema.Literals(['todo', 'in_progress', 'done', 'cancelled'])
export type StatusCategory = Schema.Schema.Type<typeof StatusCategorySchema>

export const SprintStatusSchema = Schema.Literals(['planned', 'active', 'completed'])
export type SprintStatus = Schema.Schema.Type<typeof SprintStatusSchema>

export const IssueStatusSchema = Schema.Literals(['backlog', 'todo', 'in_progress', 'in_review', 'done', 'cancelled'])
export type IssueStatus = Schema.Schema.Type<typeof IssueStatusSchema>

export const IssuePrioritySchema = Schema.Literals(['urgent', 'high', 'medium', 'low', 'none'])
export type IssuePriority = Schema.Schema.Type<typeof IssuePrioritySchema>

export const IssueLinkTypeSchema = Schema.Literals(['blocks', 'relates_to', 'duplicates'])
export type IssueLinkType = Schema.Schema.Type<typeof IssueLinkTypeSchema>

export const CustomFieldTypeSchema = Schema.Literals(['text', 'number', 'select', 'date', 'user'])
export type CustomFieldType = Schema.Schema.Type<typeof CustomFieldTypeSchema>

export const AuthorKindSchema = Schema.Literals(['human', 'agent'])
export type AuthorKind = Schema.Schema.Type<typeof AuthorKindSchema>

export const AgentKindSchema = Schema.Literals(['agent', 'human'])
export type AgentKind = Schema.Schema.Type<typeof AgentKindSchema>

export const AgentStatusSchema = Schema.Literals(['active', 'ended'])
export type AgentStatus = Schema.Schema.Type<typeof AgentStatusSchema>

export const AttachmentKindSchema = Schema.Literals(['file', 'wiki_ref', 'url'])
export type AttachmentKind = Schema.Schema.Type<typeof AttachmentKindSchema>

export const AttachmentEntityTypeSchema = Schema.Literals(['issue', 'wiki_page'])
export type AttachmentEntityType = Schema.Schema.Type<typeof AttachmentEntityTypeSchema>

export const ActivityEntityTypeSchema = Schema.Literals(['issue', 'wiki_page', 'project', 'group'])
export type ActivityEntityType = Schema.Schema.Type<typeof ActivityEntityTypeSchema>

export const WikiActionSchema = Schema.Literals(['created', 'updated', 'deleted'])
export type WikiAction = Schema.Schema.Type<typeof WikiActionSchema>

const OptionalNullableString = Schema.optionalKey(Schema.NullOr(Schema.String))

export const WorkspaceBrandJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    accent: OptionalNullableString,
    displayName: OptionalNullableString,
    fontFamily: OptionalNullableString,
    fontUrl: OptionalNullableString,
    logoR2Key: OptionalNullableString,
    onAccent: OptionalNullableString,
  }),
)

export const StringArrayJsonSchema = Schema.fromJsonString(Schema.Array(Schema.String))

const decodeStringArrayJsonRaw = Schema.decodeEffect(StringArrayJsonSchema)
const decodeWorkspaceBrandRaw = Schema.decodeEffect(WorkspaceBrandJsonSchema)
const isWorkspaceRole = Schema.is(WorkspaceRoleSchema)
const isProjectRole = Schema.is(ProjectRoleSchema)
const isStatusCategory = Schema.is(StatusCategorySchema)
const isSprintStatus = Schema.is(SprintStatusSchema)

export const decodeStringArrayJson = (operation: string, raw: string): Effect.Effect<string[], DataQueryError> =>
  decodeStringArrayJsonRaw(raw).pipe(
    Effect.map((items) => [...items]),
    Effect.mapError((cause) => new DataQueryError({ cause, operation })),
  )

export const decodeWorkspaceBrand = (operation: string, raw: string): Effect.Effect<WorkspaceBrand, DataQueryError> =>
  decodeWorkspaceBrandRaw(raw).pipe(
    Effect.map((parsed): WorkspaceBrand => ({
      ...(Predicate.isNotNullish(parsed.accent) ? { accent: parsed.accent } : undefined),
      ...(Predicate.isNotNullish(parsed.displayName) ? { displayName: parsed.displayName } : undefined),
      ...(Predicate.isNotNullish(parsed.fontFamily) ? { fontFamily: parsed.fontFamily } : undefined),
      ...(Predicate.isNotNullish(parsed.fontUrl) ? { fontUrl: parsed.fontUrl } : undefined),
      ...(Predicate.isNotNullish(parsed.logoR2Key) ? { logoR2Key: parsed.logoR2Key } : undefined),
      ...(Predicate.isNotNullish(parsed.onAccent) ? { onAccent: parsed.onAccent } : undefined),
    })),
    Effect.mapError((cause) => new DataQueryError({ cause, operation })),
  )

export const decodeWorkspaceRole = (operation: string, raw: string): Effect.Effect<WorkspaceRole, DataQueryError> =>
  isWorkspaceRole(raw)
    ? Effect.succeed(raw)
    : Effect.fail(new DataQueryError({ cause: { expected: 'WorkspaceRole', value: raw }, operation }))

export const decodeProjectRole = (operation: string, raw: string): Effect.Effect<ProjectRole, DataQueryError> =>
  isProjectRole(raw)
    ? Effect.succeed(raw)
    : Effect.fail(new DataQueryError({ cause: { expected: 'ProjectRole', value: raw }, operation }))

export const decodeStatusCategory = (operation: string, raw: string): Effect.Effect<StatusCategory, DataQueryError> =>
  isStatusCategory(raw)
    ? Effect.succeed(raw)
    : Effect.fail(new DataQueryError({ cause: { expected: 'StatusCategory', value: raw }, operation }))

export const decodeSprintStatus = (operation: string, raw: string): Effect.Effect<SprintStatus, DataQueryError> =>
  isSprintStatus(raw)
    ? Effect.succeed(raw)
    : Effect.fail(new DataQueryError({ cause: { expected: 'SprintStatus', value: raw }, operation }))
