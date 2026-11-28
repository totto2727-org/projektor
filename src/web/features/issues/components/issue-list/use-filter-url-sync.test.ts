'use client'
import { describe, expect, test } from 'vite-plus/test'

import { parseDateField } from './use-filter-url-sync.ts'

describe('parseDateField from the issue list URL', () => {
  test("passes through 'completed'", () => {
    expect(parseDateField('completed')).toBe('completed')
  })

  test("passes through 'updated'", () => {
    expect(parseDateField('updated')).toBe('updated')
  })

  test('returns an empty string for null', () => {
    // oxlint-disable-next-line unicorn/no-null -- URLSearchParams.get returns null for a missing key.
    expect(parseDateField(null)).toBe('')
  })

  test('returns an empty string for an unrecognized value', () => {
    expect(parseDateField('created')).toBe('')
  })
})
