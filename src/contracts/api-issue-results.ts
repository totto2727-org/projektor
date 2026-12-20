import { Schema } from 'effect'

import { BooleanSchema, Id, Keyed, NumberSchema, Ok, StringSchema, array } from './api-result-codecs.ts'
import { TaskStatus, TaskType } from './api-workspace-results.ts'
import { extendStructInOrder, structInOrder } from './ordered-schema.ts'
import { WorkspaceBrandOverridesSchema } from './workspace-brand.ts'

const IssueLink = structInOrder([
  ['id', StringSchema],
  ['type', Schema.Literals(['blocks', 'blocked_by', 'relates_to', 'duplicates'])],
  ['linkedIssueId', StringSchema],
  ['linkedIssueTitle', StringSchema],
  ['linkedIssueNumber', NumberSchema],
  ['linkedIssueProjectKey', StringSchema],
  ['linkedIssueStatusCategory', StringSchema],
  ['createdById', StringSchema],
  ['createdAt', NumberSchema],
])

const Rollup = structInOrder([
  ['total', NumberSchema],
  ['byStatus', Schema.Record(StringSchema, NumberSchema)],
  ['done', NumberSchema],
  ['remaining', NumberSchema],
])

const FieldValue = Schema.Struct({ key: StringSchema, label: StringSchema, type: StringSchema, value: StringSchema })

const IssueOptionalText = Schema.optionalKey(StringSchema)
const IssueOptionalNumber = Schema.optionalKey(NumberSchema)

const IssueFields = {
  id: StringSchema,
  workspace_id: StringSchema,
  project_id: StringSchema,
  number: NumberSchema,
  title: StringSchema,
  status: StringSchema,
  priority: StringSchema,
  assignee_id: IssueOptionalText,
  labels: StringSchema,
  parent_id: IssueOptionalText,
  type_id: IssueOptionalText,
  status_id: IssueOptionalText,
  status_category: IssueOptionalText,
  sprint_id: IssueOptionalText,
  created_by_id: StringSchema,
  author_kind: IssueOptionalText,
  created_at: NumberSchema,
  updated_at: NumberSchema,
  completed_at: IssueOptionalNumber,
  needs_audit: BooleanSchema,
  project_key: IssueOptionalText,
  project_name: IssueOptionalText,
  type_key: IssueOptionalText,
  type_name: IssueOptionalText,
  status_key: IssueOptionalText,
  status_name: IssueOptionalText,
}

const IssueListItem = extendStructInOrder(IssueFields, [
  ['body', Schema.optional(StringSchema)],
  ['assignee_name', IssueOptionalText],
  ['customFields', array(FieldValue)],
  ['rollup', Schema.optional(Rollup)],
  ['url', IssueOptionalText],
])

const IssueDetail = extendStructInOrder(IssueFields, [
  ['body', StringSchema],
  ['rollup', Rollup],
  ['links', array(IssueLink)],
  ['customFields', array(FieldValue)],
  ['url', IssueOptionalText],
])

const PrioritizedIssue = structInOrder([
  ['id', StringSchema],
  ['title', StringSchema],
  ['status', StringSchema],
  ['priority', StringSchema],
  ['project_id', StringSchema],
  ['number', NumberSchema],
  ['status_id', IssueOptionalText],
  ['status_category', IssueOptionalText],
  ['_score', NumberSchema],
  ['_score_breakdown', Schema.Struct({ centrality: NumberSchema, priority: NumberSchema, story_points: NumberSchema })],
  ['needsGrooming', Schema.optional(Schema.Literal(true))],
  ['missingCriteria', Schema.optional(array(StringSchema))],
])

const Sprint = structInOrder([
  ['id', StringSchema],
  ['workspaceId', StringSchema],
  ['projectId', StringSchema],
  ['name', StringSchema],
  ['goal', Schema.optionalKey(StringSchema)],
  ['status', Schema.Literals(['planned', 'active', 'completed'])],
  ['startDate', Schema.optionalKey(NumberSchema)],
  ['endDate', Schema.optionalKey(NumberSchema)],
  ['createdAt', NumberSchema],
  ['updatedAt', NumberSchema],
])

const BatchIssue = Schema.Struct({
  ...IssueFields,
  body: Schema.optional(StringSchema),
  customFields: array(FieldValue),
  url: IssueOptionalText,
})

const WorkspaceMember = structInOrder([
  ['id', StringSchema],
  ['name', StringSchema],
  ['email', StringSchema],
  ['avatarUrl', Schema.optionalKey(StringSchema)],
  ['role', StringSchema],
  ['joinedAt', NumberSchema],
])

export const sprintResults = [
  ['apiListSprints', Schema.Struct({ items: array(Sprint) })],
  ['apiGetSprint', Sprint],
  ['apiCreateSprint', Id],
  ['apiUpdateSprint', Ok],
  ['apiCompleteSprint', Ok],
  ['apiDeleteSprint', Ok],
  [
    'apiMoveIssuesToSprint',
    Schema.Union([
      array(Schema.Never),
      structInOrder([
        ['ok', BooleanSchema],
        ['count', NumberSchema],
      ]),
    ]),
  ],
] as const

export const issueResults = [
  ['apiDeleteLink', Ok],
  ['apiListLinksForIssue', array(IssueLink)],
  [
    'apiListIssues',
    structInOrder([
      ['items', array(IssueListItem)],
      ['total', IssueOptionalNumber],
      ['nextCursor', IssueOptionalText],
    ]),
  ],
  ['apiResolveIssueIdParam', StringSchema],
  ['apiGetIssue', IssueDetail],
  [
    'apiGetIssuesBatch',
    Schema.Struct({
      items: array(BatchIssue),
      missing: array(StringSchema),
    }),
  ],
  ['apiCreateIssue', Schema.Struct({ id: StringSchema, number: NumberSchema })],
  ['apiUpdateIssue', Ok],
  ['apiDeleteIssue', Ok],
  [
    'apiGetPrioritizedIssues',
    structInOrder([
      ['issues', array(PrioritizedIssue)],
      ['droppedNotReady', Schema.optional(NumberSchema)],
      ['degraded', Schema.optional(BooleanSchema)],
    ]),
  ],
  [
    'apiSearchIssues',
    array(
      structInOrder([
        ['id', StringSchema],
        ['number', NumberSchema],
        ['title', StringSchema],
        ['status', StringSchema],
        ['priority', StringSchema],
        ['project_id', IssueOptionalText],
        ['project_key', IssueOptionalText],
        ['project_name', IssueOptionalText],
      ]),
    ),
  ],
  ['apiListTaskStatuses', array(TaskStatus)],
  ['apiCreateTaskStatus', Keyed],
  ['apiUpdateTaskStatus', Ok],
  ['apiDeleteTaskStatus', Ok],
  ['apiCreateTaskType', Keyed],
  ['apiListTaskTypes', array(TaskType)],
  ['apiUpdateTaskType', Ok],
  ['apiDeleteTaskType', Ok],
  ['apiCreateShareToken', Schema.Struct({ token: StringSchema, url: StringSchema })],
  ['apiRevokeShareToken', Schema.Void],
  ['apiUpdateWorkspace', Ok],
  [
    'apiGetWorkspaceWithMembers',
    structInOrder([
      ['id', StringSchema],
      ['name', StringSchema],
      ['slug', StringSchema],
      ['currentUserRole', Schema.optional(StringSchema)],
      ['members', array(WorkspaceMember)],
    ]),
  ],
  [
    'apiListTokens',
    array(
      structInOrder([
        ['id', StringSchema],
        ['name', StringSchema],
        ['scopes', array(StringSchema)],
        ['lastUsedAt', Schema.optionalKey(NumberSchema)],
        ['expiresAt', Schema.optionalKey(NumberSchema)],
        ['createdAt', NumberSchema],
      ]),
    ),
  ],
  ['apiInviteMember', Ok],
  ['apiRemoveMember', Ok],
  ['apiUpdateMemberRole', Ok],
  ['apiDeleteWorkspace', Ok],
  [
    'apiGetWorkspaceMcpInfo',
    structInOrder([
      ['mcpUrl', StringSchema],
      ['workspaceId', StringSchema],
      ['workspaceSlug', StringSchema],
      ['mcpAddCommandTemplate', StringSchema],
    ]),
  ],
  ['apiGetWorkspaceBrand', WorkspaceBrandOverridesSchema],
  ['apiUpdateWorkspaceBrand', WorkspaceBrandOverridesSchema],
  ['apiDeleteWorkspaceLogo', Ok],
] as const
