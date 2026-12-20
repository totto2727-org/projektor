import { Schema } from 'effect'

import {
  MAX_SOURCE_NAME_LENGTH,
  MAX_SOURCE_DESCRIPTION_LENGTH,
  MAX_ALLOWED_ORIGIN_LENGTH,
  MAX_ALLOWED_ORIGIN_COUNT,
} from '#contracts/feedback-limits.ts'
import {
  FeedbackRows,
  FeedbackSource,
  FeedbackSources,
  FeedbackSummaries,
  FeedbackSummary,
} from '#contracts/feedback-results.ts'
import { structInOrder } from '#contracts/ordered-schema.ts'

const MIN_SOURCE_NAME_LENGTH = 1
const MIN_IDENTIFIER_LENGTH = 1

export const FeedbackIdentifier = Schema.String.check(Schema.isMinLength(MIN_IDENTIFIER_LENGTH))
export const SourceFields = structInOrder([
  ['name', Schema.String.check(Schema.isMinLength(MIN_SOURCE_NAME_LENGTH), Schema.isMaxLength(MAX_SOURCE_NAME_LENGTH))],
  ['description', Schema.String.check(Schema.isMaxLength(MAX_SOURCE_DESCRIPTION_LENGTH))],
  [
    'origins',
    Schema.String.check(
      Schema.makeFilter((raw) => {
        const origins = raw
          .split(/[\n,]/u)
          .map((value) => value.trim())
          .filter(Boolean)
        return (
          (origins.length <= MAX_ALLOWED_ORIGIN_COUNT &&
            origins.every((origin) => origin.length <= MAX_ALLOWED_ORIGIN_LENGTH)) ||
          'Enter at most 50 origins, each at most 2000 characters.'
        )
      }),
    ),
  ],
])
export const StatusFields = Schema.Struct({
  status: Schema.Literals(['', 'new', 'reviewed', 'actioned']),
})
export const Ok = Schema.Struct({ ok: Schema.Literal(true) })
export const Converted = Schema.Struct({
  id: Schema.String,
  number: Schema.optional(Schema.Number),
})
export const CreatedSource = Schema.Struct({ id: Schema.String, token: Schema.String })
export const FeedbackIndexSchema = Schema.Struct({ sources: FeedbackSources, summaries: FeedbackSummaries })
export const FeedbackDetailSchema = structInOrder([
  ['source', FeedbackSource],
  ['sources', FeedbackSources],
  ['rows', FeedbackRows],
  ['summary', Schema.optionalKey(FeedbackSummary)],
  ['status', StatusFields.fields.status],
  ['projectId', Schema.String],
  ['workspaceSlug', Schema.String],
])
