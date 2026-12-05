import { String, Predicate, Schema } from 'effect'

import { fieldsInOrder } from './ordered-fields.ts'
import { structInOrder } from './ordered-schema.ts'
import { SECONDS_PER_DAY } from './time.ts'

export const RateLimitTestPolicy = structInOrder([
  ['epoch', Schema.optional(Schema.String)],
  ['nowMs', Schema.optional(Schema.String)],
  ['authMax', Schema.optional(Schema.String)],
  ['apiMax', Schema.optional(Schema.String)],
  ['windowSecs', Schema.optional(Schema.String)],
])
export const RateLimitRequest = Schema.Struct({
  authorization: Schema.optional(Schema.String),
  ip: Schema.optional(Schema.String),
  testPolicy: Schema.optional(RateLimitTestPolicy),
})
export const RateLimitResult = Schema.OptionFromNullOr(Schema.Struct({ retryAfter: Schema.Number }))
const MIN_RATE_COUNTER_KEY_LENGTH = 1
const MAX_RATE_COUNTER_KEY_LENGTH = 1024
const MIN_RATE_COUNTER_WINDOW_SECONDS = 1

const rateCounterWindow = fieldsInOrder([
  ['minimum', MIN_RATE_COUNTER_WINDOW_SECONDS],
  ['maximum', SECONDS_PER_DAY],
])

export const RateCounterRequest = structInOrder([
  [
    'key',
    Schema.String.check(
      Schema.isMinLength(MIN_RATE_COUNTER_KEY_LENGTH),
      Schema.isMaxLength(MAX_RATE_COUNTER_KEY_LENGTH),
    ),
  ],
  ['windowSecs', Schema.Number.check(Schema.isInt(), Schema.isBetween(rateCounterWindow))],
  ['testPolicy', Schema.optional(RateLimitTestPolicy)],
])

export const LIMITER_TIMEOUT_MS = 500

const DECIMAL_RADIX = 10

/**
 * Read the decimal prefix of a rate-limit setting.
 *
 * @param {string} value The configured value or the caller's default.
 * @returns {number} The decimal prefix, or NaN when there is no decimal prefix.
 */
export const parseRateLimitSetting = function parseRateLimitSetting(value: string): number {
  return Number.parseInt(value, DECIMAL_RADIX)
}

/**
 * Share counter names with the native fixture and use unprefixed keys in production.
 *
 * @param {{ENVIRONMENT?: string, RATE_LIMIT_TEST_EPOCH?: string}} env The deployment mode and optional test epoch.
 * @param {string} key The base counter key for the caller and request category.
 * @returns {string} The key with a nonempty test epoch prefix when a fixture has one configured.
 */
export const rateLimiterObjectName = function rateLimiterObjectName(
  env: { ENVIRONMENT?: string; RATE_LIMIT_TEST_EPOCH?: string },
  key: string,
): string {
  const epoch = env.ENVIRONMENT === 'production' ? undefined : env.RATE_LIMIT_TEST_EPOCH
  return Predicate.isNotNullish(epoch) && String.isNonEmpty(epoch) ? `${epoch}|${key}` : key
}

export const rateLimitTestPolicy = function rateLimitTestPolicy(env: {
  ENVIRONMENT?: string
  RATE_LIMIT_TEST_EPOCH?: string
  RATE_LIMIT_TEST_NOW_MS?: string
  RATE_LIMIT_AUTH_MAX?: string
  RATE_LIMIT_API_MAX?: string
  RATE_LIMIT_WINDOW_SECS?: string
}): typeof RateLimitTestPolicy.Type | undefined {
  if (env.ENVIRONMENT === 'production') {
    return undefined
  }
  return fieldsInOrder([
    ['epoch', env.RATE_LIMIT_TEST_EPOCH],
    ['nowMs', env.RATE_LIMIT_TEST_NOW_MS],
    ['authMax', env.RATE_LIMIT_AUTH_MAX],
    ['apiMax', env.RATE_LIMIT_API_MAX],
    ['windowSecs', env.RATE_LIMIT_WINDOW_SECS],
  ])
}
