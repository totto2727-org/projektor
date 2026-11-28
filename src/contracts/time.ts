import { DateTime, Option, Schema } from 'effect'

export const MILLISECONDS_PER_SECOND = 1000
export const MILLISECONDS_PER_DAY = 86_400_000
export const SECONDS_PER_MINUTE = 60
export const SECONDS_PER_HOUR = 3600
export const SECONDS_PER_DAY = 86_400
export const AGENT_SESSION_HEARTBEAT_TTL_SECONDS = 120
export const DAYS_PER_WEEK = 7
export const SECONDS_PER_WEEK = DAYS_PER_WEEK * SECONDS_PER_DAY
export const LAST_SECOND_OF_DAY = 86_399

const ISO_DATE_START = 0
const ISO_DATE_LENGTH = 10
const CALENDAR_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u

/**
 * Take the calendar prefix of the native ISO timestamp.
 *
 * @param {DateTime.Utc} date The date to format in UTC.
 * @returns {string} The first ten characters of the ISO timestamp.
 */
export const formatUtcDatePrefix = function formatUtcDatePrefix(date: DateTime.Utc): string {
  return DateTime.formatIso(date).slice(ISO_DATE_START, ISO_DATE_LENGTH)
}

const decodeDateString = Schema.decodeOption(Schema.DateFromString)

/**
 * Preserve the host's local interpretation of date-time strings without an offset.
 *
 * @param {string} text The timestamp supplied by the caller.
 * @returns {number} Epoch milliseconds, or NaN for an invalid date.
 */
export const parseDateMilliseconds = function parseDateMilliseconds(text: string): number {
  const date = decodeDateString(text)
  return Option.isSome(date) ? date.value.getTime() : Number.NaN
}

export const currentEpochMilliseconds = function currentEpochMilliseconds(): number {
  return DateTime.toEpochMillis(DateTime.nowUnsafe())
}

export const currentEpochSeconds = function currentEpochSeconds(): number {
  return Math.floor(currentEpochMilliseconds() / MILLISECONDS_PER_SECOND)
}

/** Return the exclusive lower bound for an agent session's live heartbeat.
 *
 * A session is live only when its heartbeat is strictly greater than this cutoff.
 * @returns {number} Epoch seconds at the heartbeat TTL boundary.
 */
export const agentSessionHeartbeatCutoff = function agentSessionHeartbeatCutoff(): number {
  return currentEpochSeconds() - AGENT_SESSION_HEARTBEAT_TTL_SECONDS
}

const utcMidnight = function utcMidnight(day: string): Option.Option<DateTime.Utc> {
  return DateTime.make(`${day}T00:00:00Z`)
}

export const utcMidnightMilliseconds = function utcMidnightMilliseconds(day: string): number {
  return Option.match(utcMidnight(day), {
    onNone: () => Number.NaN,
    onSome: DateTime.toEpochMillis,
  })
}

export const canonicalUtcDayMilliseconds = function canonicalUtcDayMilliseconds(day: string): number {
  if (!CALENDAR_DAY_PATTERN.test(day)) {
    return Number.NaN
  }
  return Option.match(utcMidnight(day), {
    onNone: () => Number.NaN,
    onSome: (instant) => (DateTime.formatIsoDateUtc(instant) === day ? DateTime.toEpochMillis(instant) : Number.NaN),
  })
}
