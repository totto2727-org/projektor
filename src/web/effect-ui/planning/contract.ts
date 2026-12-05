import { Schema } from 'effect'

import { MAX_ISSUE_BODY_LENGTH, MAX_ISSUE_TITLE_LENGTH } from '#contracts/issue-limits.ts'
import { MoveSprintIssuesSchema, PlanningScopeFields, SprintDraftFields } from '@/features/planning/input-schemas.ts'

export const SPRINTS = '/sprints'
export const EPICS = '/epics'
export const METRICS = '/metrics'
export const CREATE_SPRINT = '/sprints/create'
export const EDIT_SPRINT = '/sprints/edit'
export const SET_SPRINT_STATUS = '/sprints/status'
export const DELETE_SPRINT = '/sprints/delete'
export const MOVE_SPRINT_ISSUES = '/sprints/move-issues'
export const CREATE_EPIC = '/epics/create'
export const MAX_SPRINT_NAME_LENGTH = 100
export const MAX_SPRINT_GOAL_LENGTH = 280
export const SEE_OTHER = 303
export const PLANNING_PAGE_SIZE = 100
const MIN_MOVE_ISSUES = 1

export const PlanningScopeSchema = Schema.Struct(PlanningScopeFields)
export type PlanningScope = typeof PlanningScopeSchema.Type

export const EpicPriorities = Schema.Literals(['urgent', 'high', 'medium', 'low', 'none'])

const sprintFields = { ...PlanningScopeFields, ...SprintDraftFields }
const sprintDatesInOrder = Schema.makeFilter(
  ({ start, end }: { start: string; end: string }) => !start || !end || start <= end,
)
export const CreateSprint = Schema.Struct(sprintFields).check(sprintDatesInOrder)
export const EditSprint = Schema.Struct({ ...sprintFields, sprintId: Schema.NonEmptyString }).check(sprintDatesInOrder)
export const SetSprintStatus = Schema.Struct({
  ...PlanningScopeFields,
  sprintId: Schema.NonEmptyString,
  status: Schema.Literals(['planned', 'active', 'completed']),
})
export const DeleteSprint = Schema.Struct({
  ...PlanningScopeFields,
  sprintId: Schema.NonEmptyString,
  confirm: Schema.Literal('yes'),
})

const MoveFields = MoveSprintIssuesSchema.fields
export const MoveSprint = Schema.Struct({
  ...MoveFields,
  issueIds: Schema.ArrayEnsure(Schema.NonEmptyString).check(
    Schema.isMinLength(MIN_MOVE_ISSUES),
    Schema.isMaxLength(PLANNING_PAGE_SIZE),
  ),
}).check(Schema.makeFilter(({ sprintId, targetId }) => sprintId !== targetId))

export const CreateEpic = Schema.Struct({
  ...PlanningScopeFields,
  title: Schema.Trim.pipe(Schema.decodeTo(Schema.NonEmptyString)).check(Schema.isMaxLength(MAX_ISSUE_TITLE_LENGTH)),
  body: Schema.String.check(Schema.isMaxLength(MAX_ISSUE_BODY_LENGTH)),
})

export const planningHref = (
  path: string,
  { workspaceSlug, projectId }: PlanningScope,
  extras?: Record<string, string>,
): string => `${path}?${new URLSearchParams({ workspace: workspaceSlug, projectId, ...extras })}`
