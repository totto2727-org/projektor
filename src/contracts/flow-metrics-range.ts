import { DateTime, Option } from 'effect'

import { DAYS_PER_WEEK, SECONDS_PER_DAY, SECONDS_PER_WEEK } from './time.ts'

const FIRST_SHORT_YEAR = 0
const YEARS_PER_CENTURY = 100
const SHORT_YEAR_BASE = 1900
const CALENDAR_MONTH_OFFSET = 1
const FIRST_MONDAY_EPOCH_DAY = 4
const DEFAULT_BUCKET_HISTORY_WEEKS = 5
const DEFAULT_WIP_HISTORY_DAYS = 30

/**
 * Align the timestamp to the start of its UTC ISO week.
 *
 * @param {number} timestamp Unix seconds before or after the epoch.
 * @returns {number} The aligned timestamp in Unix seconds.
 */
export const mondayAtOrBefore = function mondayAtOrBefore(timestamp: number): number {
  const dayIndex = Math.floor(timestamp / SECONDS_PER_DAY)
  const daysSinceMonday = ((dayIndex % DAYS_PER_WEEK) + DAYS_PER_WEEK - FIRST_MONDAY_EPOCH_DAY) % DAYS_PER_WEEK
  return (dayIndex - daysSinceMonday) * SECONDS_PER_DAY
}

export const flowMetricsUtcMidnight = function flowMetricsUtcMidnight(now: Date): Option.Option<DateTime.Utc> {
  const year = now.getUTCFullYear()
  // Preserve the reporting window's historical Date.UTC interpretation of years 0–99.
  return DateTime.make({
    year: year >= FIRST_SHORT_YEAR && year < YEARS_PER_CENTURY ? year + SHORT_YEAR_BASE : year,
    month: now.getUTCMonth() + CALENDAR_MONTH_OFFSET,
    day: now.getUTCDate(),
  })
}

/**
 * Return the Monday that starts the default reporting window, five weeks before the current Monday.
 *
 * @param {Date} now The reference date.
 * @returns {Date} The start of the reporting window at midnight UTC.
 */
export const defaultFlowMetricsStartDate = function defaultFlowMetricsStartDate(now: Date): Date {
  const midnight = flowMetricsUtcMidnight(now)
  if (Option.isNone(midnight)) {
    return structuredClone(now)
  }
  const monday = DateTime.startOf(midnight.value, 'week', { weekStartsOn: 1 })
  return DateTime.toDateUtc(DateTime.subtract(monday, { weeks: DEFAULT_BUCKET_HISTORY_WEEKS }))
}

/**
 * Use the same default starts for validation and bucket generation.
 *
 * @param {number} now The current timestamp in Unix seconds.
 * @returns {{bucketSince: number, wipSince: number}} The default times for regular buckets and work in progress.
 */
export const flowMetricsDefaultStarts = function flowMetricsDefaultStarts(now: number): {
  bucketSince: number
  wipSince: number
} {
  return {
    bucketSince: mondayAtOrBefore(now) - DEFAULT_BUCKET_HISTORY_WEEKS * SECONDS_PER_WEEK,
    wipSince: now - DEFAULT_WIP_HISTORY_DAYS * SECONDS_PER_DAY,
  }
}
