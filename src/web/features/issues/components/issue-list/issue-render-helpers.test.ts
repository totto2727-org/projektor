'use client'
import { describe, expect, test } from 'vite-plus/test'

import type { Issue } from '@/features/issues/components/board-utils.ts'

import { getStoryPoints } from './issue-render-helpers.tsx'

const makeIssue = function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: 'issue-1',
    number: 1,
    title: 'Test issue',
    priority: 'medium',
    // oxlint-disable-next-line unicorn/no-null -- Issue DTOs encode an unset assignee_id as null.
    assignee_id: null,
    // oxlint-disable-next-line unicorn/no-null -- Issue DTOs encode an unset assignee_name as null.
    assignee_name: null,
    // oxlint-disable-next-line unicorn/no-null -- Issue DTOs encode an unset parent_id as null.
    parent_id: null,
    project_key: 'PROJ',
    project_name: 'Project',
    // oxlint-disable-next-line unicorn/no-null -- Issue DTOs encode an unset type_key as null.
    type_key: null,
    // oxlint-disable-next-line unicorn/no-null -- Issue DTOs encode an unset type_name as null.
    type_name: null,
    status_id: 'status-1',
    status_key: 'todo',
    status_name: 'To Do',
    status_category: 'todo',
    // oxlint-disable-next-line unicorn/no-null -- Issue DTOs encode an unset sprint_id as null.
    sprint_id: null,
    updated_at: 1000,
    created_at: 1000,
    reviewTargets: [],
    ...overrides,
  }
}

describe('getStoryPoints from custom field values', () => {
  test('returns undefined when the issue has no custom fields', () => {
    expect(getStoryPoints(makeIssue())).toBeUndefined()
  })

  test('returns undefined when no custom field has the story_points key', () => {
    const issue = makeIssue({
      customFields: [{ key: 'team', label: 'Team', type: 'text', value: 'Core' }],
    })
    expect(getStoryPoints(issue)).toBeUndefined()
  })

  test('returns the story_points field value when present', () => {
    const issue = makeIssue({
      customFields: [{ key: 'story_points', label: 'Story Points', type: 'number', value: '5' }],
    })
    expect(getStoryPoints(issue)).toBe('5')
  })
})
