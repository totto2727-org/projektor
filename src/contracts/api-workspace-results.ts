import { Schema } from 'effect'

import { BooleanSchema, CreatedIssue, Id, NumberSchema, Ok, StringSchema, array } from './api-result-codecs.ts'
import { FeedbackRows, FeedbackSource, FeedbackSources, FeedbackSummaries } from './feedback-results.ts'
import { extendStructInOrder, structInOrder } from './ordered-schema.ts'

const Activity = structInOrder([
  ['type', StringSchema],
  ['actor', Schema.optionalKey(StringSchema)],
  ['entity_type', StringSchema],
  ['entity_id', StringSchema],
  ['entity_ref', StringSchema],
  ['summary', StringSchema],
  ['created_at', NumberSchema],
])

const OptionalMetric = Schema.optionalKey(NumberSchema)
const Distribution = structInOrder([
  ['count', NumberSchema],
  ['avg', OptionalMetric],
  ['p50', OptionalMetric],
  ['p90', OptionalMetric],
])

const HeatmapEntryFields = { path: StringSchema, segment: StringSchema, isLeaf: BooleanSchema }

const ClaimHeatmapEntry = extendStructInOrder(HeatmapEntryFields, [
  ['distinctIssueCount', NumberSchema],
  ['claimCount', NumberSchema],
])

const ContentionHeatmapEntry = extendStructInOrder(HeatmapEntryFields, [
  ['distinctRejectedIssueCount', NumberSchema],
  ['conflictCount', NumberSchema],
])

const Heatmap = Schema.Union([
  structInOrder([
    ['prefix', StringSchema],
    ['mode', Schema.Literal('claims')],
    ['totalDistinctIssues', NumberSchema],
    ['entries', array(ClaimHeatmapEntry)],
  ]),
  structInOrder([
    ['prefix', StringSchema],
    ['mode', Schema.Literal('contention')],
    ['totalDistinctIssues', NumberSchema],
    ['entries', array(ContentionHeatmapEntry)],
  ]),
])

const Project = structInOrder([
  ['id', StringSchema],
  ['workspaceId', StringSchema],
  ['name', StringSchema],
  ['key', StringSchema],
  ['description', Schema.optionalKey(StringSchema)],
  ['createdAt', NumberSchema],
  ['updatedAt', NumberSchema],
  ['agentWipLimit', Schema.optionalKey(NumberSchema)],
  ['slug', Schema.optionalKey(StringSchema)],
  ['archivedAt', Schema.optionalKey(NumberSchema)],
])

const ProjectSummary = structInOrder([
  ['id', StringSchema],
  ['name', StringSchema],
  ['key', StringSchema],
  ['slug', Schema.optionalKey(StringSchema)],
  ['description', Schema.optionalKey(StringSchema)],
  ['workspace_id', StringSchema],
  ['workspace_name', StringSchema],
  ['workspace_slug', StringSchema],
  ['open_issue_count', NumberSchema],
  ['backlog_issue_count', NumberSchema],
  ['archived_at', Schema.optionalKey(NumberSchema)],
  ['created_at', NumberSchema],
  ['updated_at', NumberSchema],
])

export const TaskType = structInOrder([
  ['id', StringSchema],
  ['workspace_id', StringSchema],
  ['key', StringSchema],
  ['name', StringSchema],
  ['color', Schema.optionalKey(StringSchema)],
  ['icon', Schema.optionalKey(StringSchema)],
  ['position', NumberSchema],
  ['is_default', NumberSchema],
])

export const TaskStatus = structInOrder([
  ['id', StringSchema],
  ['workspace_id', StringSchema],
  ['key', StringSchema],
  ['name', StringSchema],
  ['color', Schema.optionalKey(StringSchema)],
  ['position', NumberSchema],
  ['is_default', NumberSchema],
  ['is_review_step', NumberSchema],
  ['category', Schema.Literals(['todo', 'in_progress', 'done', 'cancelled'])],
])

const AgingWipStatus = Schema.Literals(['in_progress', 'in_review'])

const FlowMetrics = structInOrder([
  ['leadTime', Distribution],
  ['leadTimeExcluded', NumberSchema],
  ['cycleTime', Distribution],
  [
    'wipOverTime',
    array(
      structInOrder([
        ['date', StringSchema],
        ['count', NumberSchema],
      ]),
    ),
  ],
  ['throughputOverTime', array(Schema.Struct({ bucketStart: StringSchema, count: NumberSchema }))],
  [
    'bugShareOverTime',
    array(
      structInOrder([
        ['bucketStart', StringSchema],
        ['total', NumberSchema],
        ['bugCount', NumberSchema],
        ['bugSharePercent', OptionalMetric],
      ]),
    ),
  ],
  ['bugTypeTracked', BooleanSchema],
  ['reviewLatency', Distribution],
  ['reviewLatencyOverTime', array(Schema.Struct({ bucketStart: StringSchema, p50: OptionalMetric }))],
  ['humanInterventions', Distribution],
  ['autonomyRatio', Distribution],
  [
    'cfdOverTime',
    array(
      structInOrder([
        ['bucketStart', StringSchema],
        ['backlogTodo', NumberSchema],
        ['inProgress', NumberSchema],
        ['inReview', NumberSchema],
        ['done', NumberSchema],
      ]),
    ),
  ],
  ['timeInProgress', Distribution],
  [
    'arrivalVsCompletionOverTime',
    array(
      structInOrder([
        ['bucketStart', StringSchema],
        ['created', NumberSchema],
        ['completed', NumberSchema],
        ['net', NumberSchema],
      ]),
    ),
  ],
  ['flowEfficiency', Distribution],
  [
    'agingWip',
    array(
      structInOrder([
        ['id', StringSchema],
        ['status', AgingWipStatus],
        ['ageSeconds', NumberSchema],
      ]),
    ),
  ],
  [
    'factoryHealth',
    structInOrder([
      ['leaseExpiries', NumberSchema],
      ['abandonedClaims', NumberSchema],
      ['gateRejections', NumberSchema],
      ['wipCapPressure', NumberSchema],
    ]),
  ],
])

export const workspaceResults = [
  ['apiListFeedback', FeedbackRows],
  ['apiUpdateFeedbackStatus', Ok],
  ['apiConvertFeedbackToIssue', CreatedIssue],
  ['apiBulkMarkReviewed', Schema.Struct({ updated: NumberSchema })],
  [
    'apiBulkConvertToIssue',
    structInOrder([
      ['id', StringSchema],
      ['number', Schema.optional(NumberSchema)],
      ['convertedCount', NumberSchema],
    ]),
  ],
  ['apiGetFeedbackSummary', FeedbackSummaries],
  ['apiCreateFeedbackSource', Schema.Struct({ id: StringSchema, token: StringSchema })],
  ['apiListFeedbackSources', FeedbackSources],
  ['apiGetFeedbackSource', Schema.Struct({ ...FeedbackSource.fields, projectId: StringSchema })],
  ['apiUpdateFeedbackSource', Ok],
  ['apiRotateFeedbackSourceToken', Schema.Struct({ token: StringSchema })],
  ['apiRevokeFeedbackSource', Ok],
  ['apiGetCodeHeatmap', Heatmap],
  ['apiGetFlowMetrics', FlowMetrics],
  ['apiListProjectActivity', array(Activity)],
  [
    'apiComposePlaybook',
    structInOrder([
      ['name', StringSchema],
      ['variant', StringSchema],
      ['directive', StringSchema],
    ]),
  ],
  ['apiListProjects', array(ProjectSummary)],
  ['apiListProjectsInWorkspace', array(Project)],
  ['apiGetProject', Project],
  ['apiGetProjectBySlug', Project],
  [
    'apiCreateProject',
    structInOrder([
      ['id', StringSchema],
      ['name', StringSchema],
      ['key', StringSchema],
      ['slug', StringSchema],
    ]),
  ],
  ['apiUpdateProject', Ok],
  ['apiDeleteProject', Ok],
  ['apiCreateLink', Id],
] as const
