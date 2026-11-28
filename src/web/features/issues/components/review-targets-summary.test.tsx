// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { assert, afterEach, describe, expect, test } from 'vite-plus/test'

import type { ReviewTarget } from '#contracts/review-targets.ts'
import { issue } from '@/features/issues/test/fixtures.ts'

import { ReviewTargetsSummary } from './review-targets-summary.tsx'

const target = function target(overrides: Partial<ReviewTarget> = {}): ReviewTarget {
  return {
    id: 'reference',
    kind: 'url',
    filename: 'Reference',
    url: 'https://example.test',
    status: 'fixing',
    ...overrides,
  }
}

const summaryView = (value: Parameters<typeof ReviewTargetsSummary>[0]['issue']): React.JSX.Element => (
  <ReviewTargetsSummary issue={value} />
)

describe('issue review target summary', () => {
  afterEach(cleanup)

  test('always displays an unconfigured link, including server-rendered HTML', () => {
    const value = { ...issue(), workspaceSlug: 'team space' }
    render(summaryView(value))
    const link = screen.getByRole('link', { name: 'Review targets: 対象なし' })
    const linkHref = link.getAttribute('href')
    assert.exists(linkHref, 'Expected a link destination')
    const url = new URL(linkHref, 'https://front.test')
    expect(url.searchParams.get('workspace')).toBe('team space')
    expect(url.searchParams.get('tab')).toBe('review-targets')
    expect(renderToStaticMarkup(summaryView(value))).toContain('対象なし')
  })

  test.each([
    // oxlint-disable-next-line unicorn/no-null -- URLSearchParams.get returns null when workspace is omitted.
    [undefined, null],
    ['team space', 'team space'],
    ['team & space?#', 'team & space?#'],
  ])('opens the focused page within workspace %s', (workspaceSlug, expectedWorkspace) => {
    render(summaryView({ ...issue(), workspaceSlug }))
    const href = screen.getByRole('link', { name: 'Review targets: 対象なし' }).getAttribute('href')
    assert.exists(href, 'Expected a link destination')
    expect(href).toMatch(/^\//u)
    const url = new URL(href, 'https://front.test')
    expect(url.origin).toBe('https://front.test')
    expect(url.pathname).toMatch(/^\/projects\//u)
    expect(url.searchParams.get('workspace')).toBe(expectedWorkspace)
    expect(url.searchParams.getAll('tab')).toStrictEqual(['review-targets'])
  })

  test('prioritizes a reviewing target over earlier attachments and shows the remaining count', () => {
    const targets = Object.freeze([
      target(),
      target({ id: 'review', filename: 'Review this', status: 'in_review' }),
      target({ id: 'done', filename: 'Completed', status: 'done' }),
    ])
    render(summaryView({ ...issue(), reviewTargets: targets }))
    const link = screen.getByRole('link', { name: 'Review targets: Review this +1 (レビュー中)' })
    expect(link.textContent).toContain('+1')
    expect(screen.queryByText('Completed')).toBeNull()
    expect(link.className).toContain('border-accent')
    expect(screen.queryByText('レビュー不要')).toBeNull()
    expect(targets.map((entry) => entry.id)).toStrictEqual(['reference', 'review', 'done'])
  })

  test.each([
    ['fixing', '修正中'],
    ['changes_requested', '要修正'],
  ] as const)('shows %s as not ready for review through text and a muted treatment', (status, label) => {
    render(summaryView({ ...issue(), reviewTargets: [target({ status })] }))
    const link = screen.getByRole('link', { name: `Review targets: Reference (${label})` })
    expect(link.textContent).toContain('レビュー不要')
    expect(link.className).toContain('text-text-muted')
    expect(screen.queryByText(/^\+\d+$/u)).toBeNull()
  })

  test('preserves fallback issue and workspace identity when opening the focused page', () => {
    // oxlint-disable-next-line unicorn/no-null -- A missing project key exercises the fallback issue URL.
    render(summaryView({ ...issue(), id: 'id /?', project_key: null, workspaceSlug: 'other' }))
    const linkHref = screen.getByRole('link').getAttribute('href')
    assert.exists(linkHref, 'Expected a link destination')
    const url = new URL(linkHref, 'https://front.test')
    expect(url.pathname).toBe('/issues/view')
    expect(url.searchParams.get('id')).toBe('id /?')
    expect(url.searchParams.get('workspace')).toBe('other')
    expect(url.searchParams.get('tab')).toBe('review-targets')
  })

  test('marks a mixture of fixing and changes requested as review not needed', () => {
    render(
      summaryView({ ...issue(), reviewTargets: [target(), target({ id: 'changes', status: 'changes_requested' })] }),
    )
    const link = screen.getByRole('link', { name: 'Review targets: Reference +1 (修正中)' })
    expect(link.textContent).toContain('レビュー不要')
    expect(link.className).not.toContain('border-accent')
  })

  test('hides completed targets entirely, including their names, statuses and counts', () => {
    render(summaryView({ ...issue(), reviewTargets: [target({ filename: 'Hidden completion', status: 'done' })] }))
    const link = screen.getByRole('link', { name: 'Review targets: 対象なし' })
    expect(link.textContent).not.toContain('Hidden completion')
    expect(link.textContent).not.toContain('完了')
    expect(screen.queryByText(/^\+\d+$/u)).toBeNull()
  })
})
