import { DateTime, Option, Predicate } from 'effect'

import { MILLISECONDS_PER_SECOND } from '#contracts/time.ts'
import { formatTimestampDate, localCalendarParts } from '@/features/timestamp.ts'

const YEARS_PER_CENTURY = 100
const LEGACY_YEAR_OFFSET = 1900
const MONTH_AND_DAY_DIGITS = 2

/*
 * PROJ-875: one conversion pair between <input type="date"> strings ("YYYY-MM-DD") and
 * the API's unix seconds. Both directions use LOCAL midnight, so a date typed in and
 * read back is the same calendar day in every timezone. (`new Date("YYYY-MM-DD")`
 * parses as UTC midnight, which read back through local getters shifts the date a day
 * earlier anywhere west of UTC.)
 */

/**
 * "YYYY-MM-DD" → unix seconds at local midnight; empty/invalid → null.
 *
 * @param {string} value The date input text.
 * @returns {number | null} Local midnight in Unix seconds, or null if the input cannot be converted.
 */
export const dateInputToUnix = function dateInputToUnix(value: string): number | null {
  const parts = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/u.exec(value.trim())?.groups
  if (!parts) {
    // oxlint-disable-next-line unicorn/no-null -- The sprint edit payload sends null to clear a date the form cannot encode.
    return null
  }
  const year = Number(parts.year)
  // The date input historically interprets two-digit years as 1900–1999.
  const instant = DateTime.makeZoned(
    {
      year: year < YEARS_PER_CENTURY ? year + LEGACY_YEAR_OFFSET : year,
      month: Number(parts.month),
      day: Number(parts.day),
    },
    { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
  )
  return Option.getOrNull(
    Option.map(instant, (date) => Math.floor(DateTime.toEpochMillis(date) / MILLISECONDS_PER_SECOND)),
  )
}

/**
 * Unix seconds → "YYYY-MM-DD" in local time; null → "".
 *
 * @param {number | null | undefined} ts The Unix timestamp in seconds, when supplied.
 * @returns {string} The local calendar date for the input, or an empty string when absent.
 */
export const unixToDateInput = function unixToDateInput(ts: number | null | undefined): string {
  if (Predicate.isNullish(ts)) {
    return ''
  }
  const { year, month, day } = localCalendarParts(ts)
  return `${year}-${String(month).padStart(MONTH_AND_DAY_DIGITS, '0')}-${String(day).padStart(MONTH_AND_DAY_DIGITS, '0')}`
}

/**
 * Unix seconds → a UTC date for display; null → "—".
 *
 * @param {number | null | undefined} ts The Unix timestamp in seconds, when supplied.
 * @returns {string} The formatted UTC date, or an em dash when absent.
 */
export const formatUnixDate = function formatUnixDate(ts: number | null | undefined): string {
  if (Predicate.isNullish(ts)) {
    return '—'
  }
  return formatTimestampDate(ts)
}
