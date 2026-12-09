'use client'
import {
  SECONDS_PER_DAY,
  SECONDS_PER_HOUR,
  SECONDS_PER_MINUTE,
  MILLISECONDS_PER_SECOND,
  currentEpochMilliseconds,
} from '#contracts/time.ts'
import { formatLocalDate } from '@/features/timestamp.ts'

export { formatBytes } from '@/lib/file-size.ts'

export const PRIORITY_COLORS: Record<string, { bg: string; text: string }> = {
  urgent: { bg: 'var(--priority-urgent-bg)', text: 'var(--priority-urgent-text)' },
  high: { bg: 'var(--priority-high-bg)', text: 'var(--priority-high-text)' },
  medium: { bg: 'var(--priority-medium-bg)', text: 'var(--priority-medium-text)' },
  low: { bg: 'var(--priority-low-bg)', text: 'var(--priority-low-text)' },
  none: { bg: 'var(--priority-none-bg)', text: 'var(--priority-none-text)' },
}

export const LINK_TYPE_LABELS: Record<string, string> = {
  blocks: 'Blocks',
  blocked_by: 'Blocked by',
  relates_to: 'Relates to',
  duplicates: 'Duplicates',
}

export const LINK_TYPE_OPTIONS = [
  { label: 'Relates to', value: 'relates_to' },
  { label: 'Blocks', value: 'blocks' },
  { label: 'Blocked by', value: 'blocked_by' },
  { label: 'Duplicates', value: 'duplicates' },
]

const RELATIVE_DATE_WINDOW_DAYS = 7
export { formatLocalDate as formatDate } from '@/features/timestamp.ts'

export const relativeTime = function relativeTime(unixSeconds: number): string {
  const diff = currentEpochMilliseconds() / MILLISECONDS_PER_SECOND - unixSeconds
  if (diff < SECONDS_PER_MINUTE) {
    return 'just now'
  }
  if (diff < SECONDS_PER_HOUR) {
    return `${Math.floor(diff / SECONDS_PER_MINUTE)}m ago`
  }
  if (diff < SECONDS_PER_DAY) {
    return `${Math.floor(diff / SECONDS_PER_HOUR)}h ago`
  }
  if (diff < RELATIVE_DATE_WINDOW_DAYS * SECONDS_PER_DAY) {
    return `${Math.floor(diff / SECONDS_PER_DAY)}d ago`
  }
  return formatLocalDate(unixSeconds)
}
