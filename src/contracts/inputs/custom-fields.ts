import { Predicate, Schema } from 'effect'

import { UuidSchema, structInOrder } from './common.ts'

const MAX_KEY_LENGTH = 50
const MAX_LABEL_LENGTH = 100
const MAX_OPTION_LENGTH = 100
const MAX_OPTION_COUNT = 100

const CustomFieldTypeSchema = Schema.Literals(['text', 'number', 'select', 'date', 'user'])
const CustomFieldKey = Schema.NonEmptyString.check(
  Schema.isMaxLength(MAX_KEY_LENGTH),
  Schema.isPattern(/^[a-z][a-z0-9_]*$/u, {
    message: 'Key must start with a letter and contain only lowercase letters, digits, or underscores',
  }),
)
const CustomFieldLabel = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_LABEL_LENGTH))
const CustomFieldOption = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_OPTION_LENGTH))
const CustomFieldOptions = Schema.Array(CustomFieldOption).check(Schema.isMaxLength(MAX_OPTION_COUNT))

export const CreateCustomFieldDefSchema = structInOrder([
  ['key', CustomFieldKey.annotate({ description: 'Unique key (lowercase letters, digits, underscores)' })],
  ['label', CustomFieldLabel.annotate({ description: 'Human-readable label' })],
  ['type', CustomFieldTypeSchema.annotate({ description: 'Field type' })],
  ['options', Schema.optionalKey(CustomFieldOptions.annotate({ description: 'Allowed choices for a select field' }))],
  [
    'projectId',
    Schema.optionalKey(UuidSchema.annotate({ description: 'Scope to a project. Omit for a workspace-wide field.' })),
  ],
])

export const UpdateCustomFieldDefFields = Schema.Struct({
  label: Schema.optionalKey(CustomFieldLabel),
  options: Schema.optionalKey(
    CustomFieldOptions.annotate({ description: 'Replace choices. Use [] to remove all choices.' }),
  ),
})

export const UpdateCustomFieldDefSchema = UpdateCustomFieldDefFields.check(
  Schema.makeFilter((input) =>
    Object.values(input).some((value) => Predicate.isNotNullish(value)) ? undefined : 'Nothing to update',
  ),
)

export const CustomFieldFilterSchema = Schema.Struct({
  cfKey: Schema.optionalKey(Schema.String),
  cfOp: Schema.optionalKey(Schema.Literals(['eq', 'gt', 'gte', 'lt', 'lte'])),
  cfValue: Schema.optionalKey(Schema.String),
})
