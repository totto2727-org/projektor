import { Effect, Predicate, Schema } from 'effect'
import type { SchemaIssue } from 'effect'

import { flowMetricsDefaultStarts } from '#contracts/flow-metrics-range.ts'
import { SECONDS_PER_DAY, currentEpochSeconds } from '#contracts/time.ts'

import { NonNegativeInt, fieldIssue, structInOrder } from './common.ts'

export { flowMetricsDefaultStarts, mondayAtOrBefore } from '#contracts/flow-metrics-range.ts'

/*
 * PROJ-866: an unbounded since/until (e.g. since=0 with day granularity) generated
 * tens of thousands of buckets — each iterating the whole issue set — for a single
 * request. Bound the requestable window per granularity so both the bucket count and
 * the SQL-side issue scan (see services/flow-metrics.ts) stay bounded regardless of
 * what a caller passes. `since`/`until` stay individually optional; a missing bound is
 * filled with the service's real default (above, or "now" for `until`) for the check.
 */
const MAX_DAILY_WINDOW_DAYS = 366
const MAX_WEEKLY_WINDOW_YEARS = 5
const DAYS_PER_COMMON_YEAR = 365
const MAX_DAY_WINDOW_SECONDS = MAX_DAILY_WINDOW_DAYS * SECONDS_PER_DAY
const MAX_WEEK_WINDOW_SECONDS = MAX_WEEKLY_WINDOW_YEARS * DAYS_PER_COMMON_YEAR * SECONDS_PER_DAY

const FlowGranularitySchema = Schema.Literals(['day', 'week']).annotate({
  description: "Throughput bucket granularity, 'day' or 'week' (default 'week')",
})

type FlowGranularity = typeof FlowGranularitySchema.Type

interface FlowWindow {
  granularity: FlowGranularity
  path: 'since' | 'until'
  since: number
  until: number
}

const checkFlowWindowSpan = function checkFlowWindowSpan({
  granularity,
  path,
  since,
  until,
}: FlowWindow): SchemaIssue.Pointer | undefined {
  const maxRange = granularity === 'day' ? MAX_DAY_WINDOW_SECONDS : MAX_WEEK_WINDOW_SECONDS
  if (until - since > maxRange) {
    return fieldIssue(
      path,
      granularity === 'day'
        ? 'Window too large for granularity "day": max 366 days'
        : 'Window too large for granularity "week": max 5 years',
    )
  }
  return undefined
}

const checkFlowWindowWithSince = function checkFlowWindowWithSince({
  granularity,
  since,
  until,
}: {
  granularity: FlowGranularity
  since: number
  until: number | undefined
}): SchemaIssue.Pointer | undefined {
  const now = currentEpochSeconds()
  const end = until ?? now
  if (end < since) {
    return fieldIssue('until', 'until must be >= since')
  }
  return checkFlowWindowSpan({ granularity, path: 'since', since, until: end })
}

const DefaultFlowGranularity = FlowGranularitySchema.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed('week' as const)),
)

const FlowMetricsBase = structInOrder([
  ['projectId', Schema.NonEmptyString.annotate({ description: 'Project UUID' })],
  [
    'since',
    Schema.optionalKey(
      NonNegativeInt.annotate({ description: 'Only issues completed/active at/after this epoch-seconds time' }),
    ),
  ],
  [
    'until',
    Schema.optionalKey(
      NonNegativeInt.annotate({ description: 'Only issues completed/active at/before this epoch-seconds time' }),
    ),
  ],
  ['granularity', DefaultFlowGranularity],
])

const checkFlowMetricsWindow = function checkFlowMetricsWindow({
  granularity,
  since,
  until,
}: typeof FlowMetricsBase.Type): SchemaIssue.Pointer | undefined {
  if (Predicate.isNotNullish(since)) {
    return checkFlowWindowWithSince({ granularity, since, until })
  }
  if (Predicate.isNotNullish(until)) {
    /*
     * `until` only: the service starts from its defaults. An `until` before them
     * is valid and just yields empty series (as it always has), so there is no
     * ordering error here; only the span from the earliest default start is capped.
     */
    const defaults = flowMetricsDefaultStarts(currentEpochSeconds())
    const start = Math.min(defaults.bucketSince, defaults.wipSince)
    return checkFlowWindowSpan({ granularity, path: 'until', since: start, until })
  }
  return undefined
}

export const GetFlowMetricsSchema = FlowMetricsBase.check(Schema.makeFilter(checkFlowMetricsWindow))
