import { Predicate, Result, Schema } from 'effect'

import { FeedbackAllowedOrigins } from '#contracts/feedback-results.ts'

const decodeStoredOrigins = Schema.decodeResult(Schema.fromJsonString(FeedbackAllowedOrigins))

export const readFeedbackOrigins = (
  stored: string | null,
): Result.Result<typeof FeedbackAllowedOrigins.Type | undefined, Schema.SchemaError> =>
  Predicate.isNullish(stored) ? Result.succeed(undefined) : decodeStoredOrigins(stored)
