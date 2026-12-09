import { Schema } from 'effect'

import { structInOrder } from './ordered-schema.ts'

const optionalText = Schema.optionalKey(Schema.String)
const optionalNumber = Schema.optionalKey(Schema.Number)
export const FeedbackAllowedOrigins = Schema.mutable(Schema.Array(Schema.String))

export const FeedbackSource = structInOrder([
  ['id', Schema.String],
  ['name', Schema.String],
  ['description', optionalText],
  ['isActive', Schema.Boolean],
  ['allowedOrigins', Schema.optionalKey(FeedbackAllowedOrigins)],
  ['tokenPreview', Schema.String],
  ['createdAt', Schema.Number],
  ['revokedAt', optionalNumber],
])

export const Feedback = structInOrder([
  ['id', Schema.String],
  ['sourceId', Schema.String],
  ['sourceName', optionalText],
  ['rating', optionalNumber],
  ['ratingScale', optionalText],
  ['body', optionalText],
  ['submitterLabel', optionalText],
  ['sourceUrl', optionalText],
  ['appVersion', optionalText],
  ['status', Schema.String],
  ['linkedIssueId', optionalText],
  ['createdAt', Schema.Number],
])

const FeedbackVersionSummary = structInOrder([
  ['appVersion', optionalText],
  ['totalCount', Schema.Number],
  ['withCommentCount', Schema.Number],
  ['thumbsUpPct', optionalNumber],
  ['avgFiveStar', optionalNumber],
  ['lastSeenAt', Schema.Number],
])

export const FeedbackSummary = Schema.Struct({
  sourceId: Schema.String,
  sourceName: optionalText,
  totalCount: Schema.Number,
  versions: Schema.mutable(Schema.Array(FeedbackVersionSummary)),
})

export const FeedbackSources = Schema.mutable(Schema.Array(FeedbackSource))
export const FeedbackRows = Schema.mutable(Schema.Array(Feedback))
export const FeedbackSummaries = Schema.mutable(Schema.Array(FeedbackSummary))
