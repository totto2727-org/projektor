import { Predicate, Schema } from 'effect'

import { NonNegativeInt, fieldIssue, structInOrder } from './common.ts'

const MAX_KEY_LENGTH = 50
const MAX_NAME_LENGTH = 100
const MAX_COLOR_LENGTH = 50

const CategorySchema = Schema.Literals(['todo', 'in_progress', 'done', 'cancelled'])
const StatusKey = Schema.NonEmptyString.check(
  Schema.isMaxLength(MAX_KEY_LENGTH),
  Schema.isPattern(/^[a-z][a-z0-9_]*$/u, {
    message: 'Key must start with a letter and contain only lowercase letters, digits, or underscores',
  }),
)
const StatusName = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_NAME_LENGTH))
const StatusColor = Schema.String.check(Schema.isMaxLength(MAX_COLOR_LENGTH))
const ClearColorTuple = Schema.Tuple([Schema.Literal('color')])

export const CreateTaskStatusSchema = structInOrder([
  ['key', StatusKey.annotate({ description: 'Unique key (lowercase letters, digits, underscores)' })],
  ['name', StatusName.annotate({ description: 'Display name' })],
  ['category', CategorySchema.annotate({ description: 'Workflow bucket' })],
  ['color', Schema.optionalKey(StatusColor.annotate({ description: 'Optional color (hex or named)' }))],
  ['position', Schema.optionalKey(NonNegativeInt.annotate({ description: 'Sort order position' }))],
  [
    'isDefault',
    Schema.optionalKey(Schema.Boolean.annotate({ description: 'Set as the default status for new issues' })),
  ],
  /*
   * PROJ-749: explicit review step (the review gate + review flow metrics). Not inferred
   * from the key.
   */
  [
    'isReviewStep',
    Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          'Mark this status as a review step (completion-report gate, review flow metrics). Not inferred from the key.',
      }),
    ),
  ],
])

export const UpdateTaskStatusFields = structInOrder([
  ['name', Schema.optionalKey(StatusName)],
  ['category', Schema.optionalKey(CategorySchema)],
  ['color', Schema.optionalKey(StatusColor)],
  ['position', Schema.optionalKey(NonNegativeInt)],
  [
    'isDefault',
    Schema.optionalKey(Schema.Boolean.annotate({ description: 'Set as the default status for new issues' })),
  ],
  [
    'isReviewStep',
    Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          'Mark this status as a review step (completion-report gate, review flow metrics). Not inferred from the key.',
      }),
    ),
  ],
  ['clear', Schema.optionalKey(ClearColorTuple.annotate({ description: 'Remove the color instead of setting it' }))],
])

export const UpdateTaskStatusSchema = UpdateTaskStatusFields.check(
  Schema.makeFilter((input) =>
    Object.values(input).some((value) => Predicate.isNotNullish(value)) ? undefined : 'Nothing to update',
  ),
  Schema.makeFilter(({ clear, color }) =>
    clear && Predicate.isNotNullish(color)
      ? fieldIssue('clear', 'Color cannot be set and cleared in the same update')
      : undefined,
  ),
)
