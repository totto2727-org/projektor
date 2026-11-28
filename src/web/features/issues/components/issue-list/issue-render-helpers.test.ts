'use client'
import { describe, expect, test } from 'vite-plus/test'

import type { Issue } from '@/features/issues/components/board-utils.ts'
import { issue } from '@/features/issues/test/fixtures.ts'

import { getStoryPoints } from './issue-render-helpers.tsx'

const makeIssue = (overrides: Partial<Issue> = {}): Issue => issue({ customFields: undefined, ...overrides })

describe('getStoryPoints from custom field values', () => {
  test('returns undefined when the issue has no custom fields', () => {
    expect(getStoryPoints(makeIssue())).toBeUndefined()
  })

  test('returns undefined when no custom field has the story_points key', () => {
    const testIssue = makeIssue({
      customFields: [{ key: 'team', label: 'Team', type: 'text', value: 'Core' }],
    })
    expect(getStoryPoints(testIssue)).toBeUndefined()
  })

  test('returns the story_points field value when present', () => {
    const testIssue = makeIssue({
      customFields: [{ key: 'story_points', label: 'Story Points', type: 'number', value: '5' }],
    })
    expect(getStoryPoints(testIssue)).toBe('5')
  })
})
