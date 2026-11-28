// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { useMemo } from 'react'
import { assert, afterEach, describe, expect, test } from 'vite-plus/test'

import { issue, workspace } from '@/features/issues/test/fixtures.ts'
import type { ScopedIssue } from '@/features/issues/views/my-issues-page.tsx'

import { MyIssues } from './my-issues.tsx'

const scoped = function scoped(overrides: Partial<ScopedIssue> = {}): ScopedIssue {
  return { ...issue(), workspaceSlug: workspace.slug, ...overrides }
}

const MyIssuesFixture = ({ issues }: { issues: Readonly<ScopedIssue[]> }): React.JSX.Element => {
  const initialData = useMemo(() => ({ issues, memberships: [workspace] }), [issues])
  return <MyIssues initialData={initialData} />
}

const show = function show(issues: Readonly<ScopedIssue[]>): ReturnType<typeof render> {
  return render(<MyIssuesFixture issues={issues} />)
}

const titles = function titles(): string[] {
  return within(screen.getByRole('table'))
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(within(row).getAllByRole('cell')[1]).getAllByRole('link')[0].textContent)
}

describe('my Issues focus order', () => {
  afterEach(cleanup)

  test('uses one four-column table without project headings', () => {
    show([
      scoped({ id: 'a', title: 'First issue', project_name: 'First project' }),
      scoped({ id: 'b', title: 'Second issue', project_name: 'Second project', workspaceSlug: 'other' }),
    ])
    expect(screen.getAllByRole('table')).toHaveLength(1)
    expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toStrictEqual([
      '#',
      'Title',
      'Priority',
      'Status',
    ])
    expect(screen.queryByRole('heading')).toBeNull()
    expect(screen.queryByText('First project')).toBeNull()
    expect(screen.queryByText('Second project')).toBeNull()
  })

  test('preserves each issue workspace in its scoped references', () => {
    show([
      scoped({ id: 'a', title: 'First issue', project_name: 'First project' }),
      scoped({ id: 'b', title: 'Second issue', project_name: 'Second project', workspaceSlug: 'other' }),
    ])
    const table = within(screen.getByRole('table'))
    expect(table.getAllByRole('link', { name: 'A-1' })).toHaveLength(2)
    expect(table.getByRole('link', { name: 'First issue' }).getAttribute('href')).toContain('workspace=workspace')
    expect(table.getByRole('link', { name: 'Second issue' }).getAttribute('href')).toContain('workspace=other')
  })

  test('orders review, progress, todo and backlog before considering priority or recency', () => {
    show([
      scoped({ id: 'backlog', title: 'Backlog', status_key: 'backlog', priority: 'urgent', updated_at: 9000 }),
      scoped({ id: 'todo', title: 'Todo', priority: 'urgent', updated_at: 8000 }),
      scoped({
        id: 'progress',
        title: 'Progress',
        status_category: 'in_progress',
        status_key: 'in_progress',
        priority: 'high',
        updated_at: 7000,
        project_key: 'B',
      }),
      scoped({
        id: 'review',
        title: 'Review',
        status_category: 'in_progress',
        status_key: 'in_review',
        priority: 'low',
        updated_at: 1000,
      }),
    ])
    expect(titles()).toStrictEqual(['Review', 'Progress', 'Todo', 'Backlog'])
  })

  test('puts higher priority before newer updates within the same status', () => {
    show(
      ['none', 'low', 'medium', 'high', 'urgent'].map((priority, index) =>
        scoped({ id: priority, title: `Priority ${priority}`, priority, updated_at: 100 - index }),
      ),
    )
    expect(titles()).toStrictEqual([
      'Priority urgent',
      'Priority high',
      'Priority medium',
      'Priority low',
      'Priority none',
    ])
  })

  test('uses newest updates first when status and priority match', () => {
    show([
      scoped({ id: 'old', title: 'Old', updated_at: 10 }),
      scoped({ id: 'new', title: 'New', updated_at: 30, project_key: 'B' }),
      scoped({ id: 'middle', title: 'Middle', updated_at: 20 }),
    ])
    expect(titles()).toStrictEqual(['New', 'Middle', 'Old'])
  })
})

describe('my Issues completion and mobile states', () => {
  afterEach(cleanup)

  test('orders custom status keys by their progress category', () => {
    show([
      scoped({ id: 'waiting', title: 'Waiting', status_key: 'waiting', priority: 'urgent' }),
      scoped({ id: 'qa', title: 'QA', status_key: 'qa', status_category: 'in_progress', priority: 'low' }),
    ])
    expect(titles()).toStrictEqual(['QA', 'Waiting'])
  })

  test('omits completed and cancelled issues, and has no include-done control', () => {
    show([
      scoped({ title: 'Open' }),
      scoped({ id: 'done', title: 'Completed', status_category: 'done', status_key: 'done' }),
      scoped({ id: 'cancelled', title: 'Cancelled', status_category: 'cancelled', status_key: 'cancelled' }),
    ])
    expect(titles()).toStrictEqual(['Open'])
    expect(screen.queryByText('Completed')).toBeNull()
    expect(screen.queryByText('Cancelled')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByText('Include done')).toBeNull()
  })

  test('counts only open issues', () => {
    show([scoped({ title: 'Open' }), scoped({ id: 'done', status_category: 'done' })])
    expect(screen.getByText('1 issue')).toBeDefined()
  })

  test.each([{ issues: [] }, { issues: [scoped({ status_category: 'done' })] }])(
    'shows the open-issue empty state: $issues',
    ({ issues }) => {
      show(issues)
      expect(screen.queryByRole('table')).toBeNull()
      expect(screen.getByText('0 issues')).toBeDefined()
      expect(screen.getByText('No open issues assigned to you')).toBeDefined()
      expect(screen.getByText('You have no open issues across any project.')).toBeDefined()
    },
  )

  test('keeps mobile cards in the same order and does not mutate canonical SSR data', () => {
    const issues = Object.freeze([
      scoped({ id: 'old', title: 'Old', updated_at: 10 }),
      scoped({ id: 'new', title: 'New', updated_at: 20 }),
    ])
    const { container } = show(issues)
    const mobile = container.querySelector(String.raw`.max-sm\:flex`)
    expect(mobile).not.toBeNull()
    assert.exists(mobile)
    expect(
      [...mobile.querySelectorAll('a')]
        .filter((link) => ['New', 'Old'].includes(link.textContent))
        .map((link) => link.textContent),
    ).toStrictEqual(['New', 'Old'])
    expect(issues.map((entry) => entry.title)).toStrictEqual(['Old', 'New'])
  })
})
