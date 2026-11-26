import { DateTime, Option } from 'effect'

import { MILLISECONDS_PER_SECOND } from '#contracts/time.ts'

const FIRST_YEAR_OF_COMMON_ERA = 1
const ISO_DATE_LENGTH = 10
const ISO_PREFIX_START = 0
const ISO_SECONDS_PREFIX_LENGTH = 19
const INVALID_DATE_TEXT = 'Invalid Date'

const toIsoTimestamp = function toIsoTimestamp(seconds: number): Option.Option<string> {
  return Option.map(DateTime.make(seconds * MILLISECONDS_PER_SECOND), DateTime.formatIso)
}

/**
 * Display API timestamps in UTC during SSR and hydration.
 *
 * @param {number} seconds Unix timestamp in seconds.
 * @returns {string} The UTC date and time or the invalid-date display.
 */
export const formatTimestamp = function formatTimestamp(seconds: number): string {
  return Option.match(toIsoTimestamp(seconds), {
    onNone: () => INVALID_DATE_TEXT,
    onSome: (iso) => `${iso.slice(ISO_PREFIX_START, ISO_SECONDS_PREFIX_LENGTH).replace('T', ' ')} UTC`,
  })
}

/**
 * Display the UTC calendar day. Date-input parsing keeps its local-midnight contract.
 *
 * @param {number} seconds Unix timestamp in seconds.
 * @returns {string} The UTC calendar day or the invalid-date display.
 */
export const formatTimestampDate = function formatTimestampDate(seconds: number): string {
  return Option.match(toIsoTimestamp(seconds), {
    onNone: () => INVALID_DATE_TEXT,
    onSome: (iso) => `${iso.slice(ISO_PREFIX_START, ISO_DATE_LENGTH)} UTC`,
  })
}

/**
 * Read local calendar parts using the host's historical offsets.
 *
 * @param {number} seconds The Unix timestamp.
 * @returns {{year: number, month: number, day: number}} Gregorian parts with astronomical year numbering.
 */
export const localCalendarParts = function localCalendarParts(seconds: number): {
  year: number
  month: number
  day: number
} {
  const instant = DateTime.make(seconds * MILLISECONDS_PER_SECOND)
  if (Option.isNone(instant)) {
    return { year: Number.NaN, month: Number.NaN, day: Number.NaN }
  }
  const formatter = new Intl.DateTimeFormat('en-US', {
    calendar: 'gregory',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    era: 'short',
  })
  const parts = Object.fromEntries(
    formatter.formatToParts(DateTime.toEpochMillis(instant.value)).map(({ type, value }) => [type, value]),
  )
  const year = Number(parts.year)
  return {
    year: parts.era === 'BC' ? FIRST_YEAR_OF_COMMON_ERA - year : year,
    month: Number(parts.month),
    day: Number(parts.day),
  }
}

const FIRST_CALENDAR_MONTH = 1
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const formatLocalDate = function formatLocalDate(seconds: number): string {
  const { year, month, day } = localCalendarParts(seconds)
  return `${MONTHS[month - FIRST_CALENDAR_MONTH]} ${day}, ${year}`
}
