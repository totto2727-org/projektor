import { Predicate, Schema } from 'effect'

import { freeTextWithin } from '#contracts/free-text.ts'
import { MAX_SPRINT_GOAL_LENGTH, MAX_SPRINT_NAME_LENGTH } from '#contracts/sprint-limits.ts'

import { UuidSchema, fieldIssue, structInOrder } from './common.ts'

const MAX_MOVE_ISSUES = 500

export const SPRINT_CLEAR_FIELDS = ['goal', 'startDate', 'endDate'] as const

const SprintStatusSchema = Schema.Literals(['planned', 'active', 'completed'])
const SprintName = freeTextWithin(MAX_SPRINT_NAME_LENGTH).check(Schema.isNonEmpty())
const SprintGoal = freeTextWithin(MAX_SPRINT_GOAL_LENGTH)
const SprintClear = Schema.NonEmptyArray(Schema.Literals(SPRINT_CLEAR_FIELDS)).check(
  Schema.isMaxLength(SPRINT_CLEAR_FIELDS.length),
)
const MoveIssueIds = Schema.NonEmptyArray(UuidSchema).check(Schema.isMaxLength(MAX_MOVE_ISSUES))

export const ListSprintsSchema = Schema.Struct({
  projectId: UuidSchema.annotate({ description: 'Project UUID' }),
})

export const CreateSprintSchema = structInOrder([
  ['projectId', UuidSchema],
  ['name', SprintName],
  ['goal', Schema.optionalKey(SprintGoal.annotate({ description: 'Sprint goal description' }))],
  ['startDate', Schema.optionalKey(Schema.Int.annotate({ description: 'Unix timestamp for sprint start' }))],
  ['endDate', Schema.optionalKey(Schema.Int.annotate({ description: 'Unix timestamp for sprint end' }))],
])

export const UpdateSprintFields = structInOrder([
  ['name', Schema.optionalKey(SprintName)],
  ['goal', Schema.optionalKey(SprintGoal)],
  ['status', Schema.optionalKey(SprintStatusSchema)],
  ['startDate', Schema.optionalKey(Schema.Int)],
  ['endDate', Schema.optionalKey(Schema.Int)],
  [
    'clear',
    Schema.optionalKey(SprintClear.annotate({ description: 'Optional fields to remove instead of setting them' })),
  ],
])

export const UpdateSprintSchema = UpdateSprintFields.check(
  Schema.makeFilter((input) =>
    Object.values(input).some((value) => Predicate.isNotNullish(value)) ? undefined : 'Nothing to update',
  ),
  Schema.makeFilter(({ clear, ...values }) =>
    (clear ?? []).some((field) => Predicate.isNotNullish(values[field]))
      ? fieldIssue('clear', 'A field cannot be set and cleared in the same update')
      : undefined,
  ),
)

export const MoveIssuesToSprintSchema = Schema.Struct({
  issueIds: MoveIssueIds.annotate({ description: 'Issue UUIDs to move (max 500)' }),
  sprintId: UuidSchema.annotate({ description: 'Target sprint UUID' }),
})
