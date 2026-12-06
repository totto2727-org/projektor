import { Schema, String } from 'effect'

import { SprintGoalText, SprintNameText } from '#contracts/free-text.ts'
import {
  canonicalUtcDayMilliseconds,
  MILLISECONDS_PER_DAY,
  MILLISECONDS_PER_SECOND,
  SECONDS_PER_MINUTE,
  utcMidnightMilliseconds,
} from '#contracts/time.ts'
import { MAX_HEATMAP_PREFIX_LENGTH, MAX_METRICS_DAYS } from '#contracts/web-limits.ts'

const MIN_MOVE_ISSUE_COUNT = 1
const MAX_MOVE_ISSUE_COUNT = 500

export const SprintListModeSchema = Schema.Literals(['all', 'planned', 'active', 'completed'])
export type SprintListMode = typeof SprintListModeSchema.Type

const required = (label: string, maximum = 200): Schema.String =>
  Schema.String.check(
    Schema.isMaxLength(maximum),
    Schema.makeFilter((value) => String.isNonEmpty(value.trim()) || `${label} is required.`),
  )
export const PlanningScopeFields = {
  workspaceSlug: required('Workspace'),
  projectId: required('Project'),
}
const date = Schema.String.check(
  Schema.makeFilter((value) => Number.isFinite(canonicalUtcDayMilliseconds(value)) || 'Enter a valid date.'),
)
const optionalDate = Schema.Union([Schema.Literal(''), date])
export const SprintDraftFields = {
  name: SprintNameText,
  goal: SprintGoalText,
  start: optionalDate,
  end: optionalDate,
}
export const MoveSprintIssuesSchema = Schema.Struct({
  ...PlanningScopeFields,
  sprintId: required('Source sprint'),
  targetId: required('Destination sprint'),
  issueIds: Schema.Array(required('Issue'))
    .pipe(Schema.mutable)
    .check(Schema.isMinLength(MIN_MOVE_ISSUE_COUNT), Schema.isMaxLength(MAX_MOVE_ISSUE_COUNT)),
}).check(
  Schema.makeFilter(
    (value) =>
      value.sprintId !== value.targetId || {
        path: ['targetId'],
        issue: 'Choose a different destination sprint.',
      },
  ),
)
export const MetricsWindowSchema = Schema.Struct({
  ...PlanningScopeFields,
  since: date,
  until: date,
  granularity: Schema.Literals(['day', 'week']),
  heatmapMode: Schema.Literals(['claims', 'contention']),
  prefix: Schema.String.check(Schema.isMaxLength(MAX_HEATMAP_PREFIX_LENGTH)),
}).check(
  Schema.makeFilter(
    (value) =>
      value.since <= value.until || {
        path: ['until'],
        issue: 'To date must not precede From date.',
      },
  ),
  Schema.makeFilter(
    (value) =>
      (utcMidnightMilliseconds(value.until) - utcMidnightMilliseconds(value.since)) / MILLISECONDS_PER_DAY <
        MAX_METRICS_DAYS || {
        path: ['until'],
        issue: `Choose a range of at most ${MAX_METRICS_DAYS} days.`,
      },
  ),
)

export const calendarTimestamp = function calendarTimestamp(value: string, offset: number): number | undefined {
  return value ? utcMidnightMilliseconds(value) / MILLISECONDS_PER_SECOND + offset * SECONDS_PER_MINUTE : undefined
}
