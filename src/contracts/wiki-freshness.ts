import { Schema } from 'effect'

export const WikiFreshnessSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal('fresh') }),
  Schema.Struct({ state: Schema.Literal('stale'), staleSince: Schema.optional(Schema.Number) }),
  Schema.Struct({ state: Schema.Literal('unverified') }),
])

export type WikiFreshness = typeof WikiFreshnessSchema.Type
