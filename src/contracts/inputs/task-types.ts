import { Predicate, Schema } from 'effect'

import { NonNegativeInt, fieldIssue, structInOrder } from './common.ts'

const MAX_KEY_LENGTH = 50
const MAX_NAME_LENGTH = 100
const MAX_COLOR_LENGTH = 50
const MAX_ICON_LENGTH = 50

export const TASK_TYPE_CLEAR_FIELDS = ['color', 'icon'] as const

const TaskTypeKey = Schema.NonEmptyString.check(
  Schema.isMaxLength(MAX_KEY_LENGTH),
  Schema.isPattern(/^[a-z][a-z0-9_]*$/u, {
    message: 'Key must start with a letter and contain only lowercase letters, digits, or underscores',
  }),
)
const TaskTypeName = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_NAME_LENGTH))
const TaskTypeColor = Schema.String.check(Schema.isMaxLength(MAX_COLOR_LENGTH))
const TaskTypeIcon = Schema.String.check(Schema.isMaxLength(MAX_ICON_LENGTH))
const TaskTypeClear = Schema.NonEmptyArray(Schema.Literals(TASK_TYPE_CLEAR_FIELDS)).check(
  Schema.isMaxLength(TASK_TYPE_CLEAR_FIELDS.length),
)

export const CreateTaskTypeSchema = structInOrder([
  ['key', TaskTypeKey.annotate({ description: 'Unique key (lowercase letters, digits, underscores)' })],
  ['name', TaskTypeName.annotate({ description: 'Display name' })],
  ['color', Schema.optionalKey(TaskTypeColor.annotate({ description: 'Optional color (hex or named)' }))],
  ['icon', Schema.optionalKey(TaskTypeIcon.annotate({ description: 'Optional icon identifier' }))],
  ['position', Schema.optionalKey(NonNegativeInt.annotate({ description: 'Sort order position' }))],
  ['isDefault', Schema.optionalKey(Schema.Boolean.annotate({ description: 'Set as the default type for new issues' }))],
])

export const UpdateTaskTypeFields = structInOrder([
  ['name', Schema.optionalKey(TaskTypeName)],
  ['color', Schema.optionalKey(TaskTypeColor)],
  ['icon', Schema.optionalKey(TaskTypeIcon)],
  ['position', Schema.optionalKey(NonNegativeInt)],
  ['isDefault', Schema.optionalKey(Schema.Boolean.annotate({ description: 'Set as the default type for new issues' }))],
  [
    'clear',
    Schema.optionalKey(TaskTypeClear.annotate({ description: 'Optional fields to remove instead of setting them' })),
  ],
])

export const UpdateTaskTypeSchema = UpdateTaskTypeFields.check(
  Schema.makeFilter((input) =>
    Object.values(input).some((value) => Predicate.isNotNullish(value)) ? undefined : 'Nothing to update',
  ),
  Schema.makeFilter(({ clear, ...values }) =>
    (clear ?? []).some((field) => Predicate.isNotNullish(values[field]))
      ? fieldIssue('clear', 'A field cannot be set and cleared in the same update')
      : undefined,
  ),
)
