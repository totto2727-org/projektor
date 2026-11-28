'use client'
import { describe, expect, test } from 'vite-plus/test'

import type { Issue, TaskStatus } from '@/features/issues/components/board-utils.ts'

import { deriveProjectDescription, deriveProjectOptions, deriveStatusOptions, deriveTypeOptions } from './derive.ts'
import type { ProjectMeta } from './types.ts'

// ─── Fixtures ────────────────────────────────────────────────────────────────

const makeProject = function makeProject(overrides: Partial<ProjectMeta> = {}): ProjectMeta {
  return {
    workspace_slug: 'test-workspace',
    id: 'project-1',
    key: 'PROJ',
    name: 'Project',
    description: 'The main project',
    ...overrides,
  }
}

const makeIssue = function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: 'issue-1',
    number: 1,
    title: 'Test issue',
    priority: 'medium',
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for an unset assignee_id.
    assignee_id: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for an unset assignee_name.
    assignee_name: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for an unset parent_id.
    parent_id: null,
    project_key: 'PROJ',
    project_name: 'Project',
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for an unset type_key.
    type_key: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for an unset type_name.
    type_name: null,
    status_id: 'status-1',
    status_key: 'todo',
    status_name: 'To Do',
    status_category: 'todo',
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for an unset sprint_id.
    sprint_id: null,
    updated_at: 1000,
    created_at: 1000,
    reviewTargets: [],
    ...overrides,
  }
}

// ─── deriveProjectDescription ──────────────────────────────────────────────

describe('deriveProjectDescription for the selected project filter', () => {
  test('returns undefined when no project filter is active', () => {
    expect(deriveProjectDescription([makeProject()], '')).toBeUndefined()
  })

  test("returns the matching project's description", () => {
    expect(deriveProjectDescription([makeProject({ key: 'PROJ', description: 'desc' })], 'PROJ')).toBe('desc')
  })

  test('returns undefined when no project matches the filter key', () => {
    expect(deriveProjectDescription([makeProject({ key: 'OTHER' })], 'PROJ')).toBeUndefined()
  })
})

// ─── deriveStatusOptions ────────────────────────────────────────────────────

describe('deriveStatusOptions from workflow statuses and issue data', () => {
  test('prefers the statuses endpoint result when non-empty', () => {
    // oxlint-disable-next-line unicorn/no-null -- An uncolored status has a null color in the API DTO.
    const statuses: TaskStatus[] = [{ id: 's1', key: 'todo', name: 'To Do', category: 'todo', color: null }]
    expect(deriveStatusOptions([makeIssue()], statuses)).toBe(statuses)
  })

  test('derives unique statuses from issues when the endpoint returned none', () => {
    const issues = [
      makeIssue({ status_id: 's1', status_key: 'todo', status_name: 'To Do' }),
      makeIssue({ status_id: 's1', status_key: 'todo', status_name: 'To Do' }),
      makeIssue({
        status_id: 's2',
        status_key: 'done',
        status_name: 'Done',
        status_category: 'done',
      }),
    ]
    expect(deriveStatusOptions(issues, [])).toStrictEqual([
      { category: 'todo', id: 's1', name: 'To Do' },
      { category: 'done', id: 's2', name: 'Done' },
    ])
  })

  test('skips issues with no status_id', () => {
    // oxlint-disable-next-line unicorn/no-null -- A missing status is represented by null in the issue DTO.
    const issues = [makeIssue({ status_id: null })]
    expect(deriveStatusOptions(issues, [])).toStrictEqual([])
  })
})

// ─── deriveProjectOptions ───────────────────────────────────────────────────

describe('deriveProjectOptions from available issues', () => {
  test('derives unique project options from issues', () => {
    const issues = [
      makeIssue({ project_key: 'A', project_name: 'Alpha' }),
      makeIssue({ project_key: 'A', project_name: 'Alpha' }),
      makeIssue({ project_key: 'B', project_name: 'Beta' }),
    ]
    expect(deriveProjectOptions(issues)).toStrictEqual([
      { key: 'A', name: 'Alpha' },
      { key: 'B', name: 'Beta' },
    ])
  })

  test('falls back to the key as the name when project_name is missing', () => {
    // oxlint-disable-next-line unicorn/no-null -- This tests the fallback for a null project name.
    expect(deriveProjectOptions([makeIssue({ project_key: 'A', project_name: null })])).toStrictEqual([
      { key: 'A', name: 'A' },
    ])
  })

  test('skips issues with no project_key', () => {
    // oxlint-disable-next-line unicorn/no-null -- This checks that a null project key is skipped.
    expect(deriveProjectOptions([makeIssue({ project_key: null })])).toStrictEqual([])
  })
})

// ─── deriveTypeOptions ──────────────────────────────────────────────────────

describe('deriveTypeOptions from issue types', () => {
  test('derives unique type options as [key, name] entries', () => {
    const issues = [
      makeIssue({ type_key: 'bug', type_name: 'Bug' }),
      makeIssue({ type_key: 'bug', type_name: 'Bug' }),
      makeIssue({ type_key: 'task', type_name: 'Task' }),
    ]
    expect(deriveTypeOptions(issues)).toStrictEqual([
      ['bug', 'Bug'],
      ['task', 'Task'],
    ])
  })

  test('falls back to the key as the name when type_name is missing', () => {
    // oxlint-disable-next-line unicorn/no-null -- This tests the fallback for a null type name.
    expect(deriveTypeOptions([makeIssue({ type_key: 'bug', type_name: null })])).toStrictEqual([['bug', 'bug']])
  })

  test('skips issues with no type_key', () => {
    // oxlint-disable-next-line unicorn/no-null -- This checks that a null type key is skipped.
    expect(deriveTypeOptions([makeIssue({ type_key: null })])).toStrictEqual([])
  })
})
