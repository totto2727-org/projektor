import { Predicate, Schema } from 'effect'

import {
  MAX_ALLOWED_ORIGIN_COUNT,
  MAX_ALLOWED_ORIGIN_LENGTH,
  MAX_BULK_FEEDBACK_COUNT,
  MAX_SOURCE_DESCRIPTION_LENGTH,
  MAX_SOURCE_NAME_LENGTH,
} from '#contracts/feedback-limits.ts'

import { fieldIssue, structInOrder } from './common.ts'

const MAX_BODY_LENGTH = 10_000
const MAX_SUBMITTER_LABEL_LENGTH = 200
const MAX_SOURCE_URL_LENGTH = 2000
const MAX_APP_VERSION_LENGTH = 100

const THUMBS_DOWN = -1
const THUMBS_UP = 1
const MIN_STAR_RATING = 1
const MAX_STAR_RATING = 5

const RatingScaleSchema = Schema.Literals(['thumbs', 'five_star'])
const FeedbackStatusSchema = Schema.Literals(['new', 'reviewed', 'actioned'])
const FeedbackBody = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_BODY_LENGTH))
const SubmitterLabel = Schema.String.check(Schema.isMaxLength(MAX_SUBMITTER_LABEL_LENGTH))
const SourceUrl = Schema.String.check(Schema.isMaxLength(MAX_SOURCE_URL_LENGTH))
const AppVersion = Schema.String.check(Schema.isMaxLength(MAX_APP_VERSION_LENGTH))

const RequiredProjectId = Schema.String.check(Schema.isNonEmpty({ message: 'projectId is required' }))
const RequiredSourceId = Schema.String.check(Schema.isNonEmpty({ message: 'sourceId is required' }))
const SourceName = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_SOURCE_NAME_LENGTH))
const SourceDescription = Schema.String.check(Schema.isMaxLength(MAX_SOURCE_DESCRIPTION_LENGTH))
const AllowedOrigin = Schema.String.check(Schema.isMaxLength(MAX_ALLOWED_ORIGIN_LENGTH))
const AllowedOrigins = Schema.Array(AllowedOrigin)
  .check(Schema.isMaxLength(MAX_ALLOWED_ORIGIN_COUNT))
  .annotate({ description: 'Allowed CORS origins for browser submission; omit for no restriction' })
const BulkFeedbackIds = Schema.NonEmptyArray(Schema.NonEmptyString)
  .check(Schema.isMaxLength(MAX_BULK_FEEDBACK_COUNT))
  .annotate({ message: 'At least one feedbackId is required' })

const SubmitFeedbackBase = structInOrder([
  ['rating', Schema.optionalKey(Schema.Int)],
  ['ratingScale', Schema.optionalKey(RatingScaleSchema)],
  ['body', Schema.optionalKey(FeedbackBody)],
  ['submitterLabel', Schema.optionalKey(SubmitterLabel)],
  ['sourceUrl', Schema.optionalKey(SourceUrl)],
  ['appVersion', Schema.optionalKey(AppVersion)],
])

const checkRatingRange = function checkRatingRange(input: typeof SubmitFeedbackBase.Type): string | undefined {
  if (Predicate.isNullish(input.rating) || Predicate.isNullish(input.ratingScale)) {
    return undefined
  }
  const valid =
    input.ratingScale === 'thumbs'
      ? input.rating === THUMBS_DOWN || input.rating === THUMBS_UP
      : input.rating >= MIN_STAR_RATING && input.rating <= MAX_STAR_RATING
  return valid ? undefined : 'rating must be -1 or 1 for thumbs, or an integer 1-5 for five_star'
}

export const SubmitFeedbackSchema = SubmitFeedbackBase.check(
  Schema.makeFilter((input) =>
    Predicate.isNotNullish(input.rating) || Predicate.isNotNullish(input.body)
      ? undefined
      : 'At least one of rating or body must be provided',
  ),
  Schema.makeFilter((input) =>
    Predicate.isNullish(input.rating) === Predicate.isNullish(input.ratingScale)
      ? undefined
      : 'ratingScale is required when rating is present, and forbidden otherwise',
  ),
  Schema.makeFilter(checkRatingRange),
)

export const CreateFeedbackSourceSchema = structInOrder([
  ['projectId', RequiredProjectId.annotate({ description: 'UUID of the project this source belongs to' })],
  ['name', SourceName],
  ['description', Schema.optionalKey(SourceDescription)],
  ['allowedOrigins', Schema.optionalKey(AllowedOrigins)],
])

export const ListFeedbackSourcesSchema = Schema.Struct({
  projectId: RequiredProjectId,
})

export const GetFeedbackSourceSchema = Schema.Struct({
  sourceId: RequiredSourceId,
})

const UpdateFeedbackSourceBase = structInOrder([
  ['sourceId', Schema.String],
  /*
   * Optional: REST routes always pass the URL path's projectId (scoping the
   * lookup to that project); MCP tools omit it and stay workspace-scoped.
   */
  ['projectId', Schema.optionalKey(Schema.NonEmptyString)],
  ['name', Schema.optionalKey(SourceName)],
  ['description', Schema.optionalKey(SourceDescription)],
  ['clearDescription', Schema.optionalKey(Schema.Literal(true))],
  ['isActive', Schema.optionalKey(Schema.Boolean)],
])

export const UpdateFeedbackSourceSchema = UpdateFeedbackSourceBase.check(
  Schema.makeFilter(({ name, description, clearDescription, isActive }) =>
    clearDescription === true || [name, description, isActive].some((value) => Predicate.isNotNullish(value))
      ? undefined
      : 'Nothing to update',
  ),
  Schema.makeFilter(({ clearDescription, description }) =>
    clearDescription && Predicate.isNotNullish(description)
      ? fieldIssue('clearDescription', 'Description cannot be set and cleared in the same update')
      : undefined,
  ),
)

export const RotateFeedbackSourceSchema = structInOrder([
  ['sourceId', Schema.String],
  ['projectId', Schema.optionalKey(Schema.NonEmptyString)],
])

export const RevokeFeedbackSourceSchema = structInOrder([
  ['sourceId', Schema.String],
  ['projectId', Schema.optionalKey(Schema.NonEmptyString)],
])

export const ListFeedbackSchema = structInOrder([
  ['projectId', RequiredProjectId],
  ['status', Schema.optionalKey(FeedbackStatusSchema)],
  ['sourceId', Schema.optionalKey(Schema.String)],
])

export const UpdateFeedbackSchema = structInOrder([
  /*
   * Optional: REST routes always pass the URL path's projectId (scoping the
   * lookup to that project); MCP tools omit it and resolve it from the feedback row.
   */
  ['projectId', Schema.optionalKey(Schema.NonEmptyString)],
  ['feedbackId', Schema.String],
  ['status', FeedbackStatusSchema],
])

export const ConvertFeedbackSchema = structInOrder([
  ['projectId', Schema.optionalKey(Schema.NonEmptyString)],
  ['feedbackId', Schema.String],
])

export const BulkFeedbackIdsSchema = structInOrder([
  ['projectId', RequiredProjectId],
  ['feedbackIds', BulkFeedbackIds],
])
