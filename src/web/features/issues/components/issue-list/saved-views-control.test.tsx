// @vitest-environment jsdom

'use client'

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Function } from 'effect'
import type { JSX } from 'react'
import { assert, afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import type { SavedViewFilters } from '@/features/issues/components/saved-views.ts'

import { SavedViewsControl } from './saved-views-control.tsx'
import { useSavedViews } from './use-saved-views.ts'

const { installIssueMatchMedia } = await vi.hoisted(async () => import('@/features/issues/test/browser.ts'))

const handleApply = Function.constVoid
const EMPTY_FILTERS: SavedViewFilters = {
  statuses: [],
  priorities: [],
  project: 'PROJ',
  type: '',
  epicId: '',
  sprintId: '',
  hideEpics: false,
  dateField: '',
  dateFrom: '',
  dateTo: '',
}

const seedViews = function seedViews(names: string[]): void {
  sessionStorage.setItem(
    'issue-views-user-a:workspace:PROJ',
    JSON.stringify(names.map((name) => ({ name, filters: EMPTY_FILTERS }))),
  )
}

const Harness = ({ onApply }: { onApply: (filters: SavedViewFilters) => void }): JSX.Element => {
  const saved = useSavedViews(
    { filterProject: 'PROJ', filtersBundle: EMPTY_FILTERS, applyFilters: onApply },
    'workspace',
    'user-a',
  )
  return <SavedViewsControl saved={saved} />
}

// Standard Base UI menus own pointer, focus and keyboard interaction.
describe('covers SavedViewsControl — generated menu', () => {
  beforeEach(() => {
    installIssueMatchMedia()
    sessionStorage.clear()
  })

  afterEach(cleanup)

  test('renders nothing when there are no saved views', () => {
    render(<Harness onApply={handleApply} />)
    expect(screen.queryByRole('button', { name: 'Saved views' })).toBeNull()
  })

  test('shows the placeholder label until a view is applied', async () => {
    expect.hasAssertions()
    seedViews(['Sprint board'])
    render(<Harness onApply={handleApply} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Saved views' }).textContent).toContain('Views')
    })
  })

  test('applies a view on selection and updates the trigger label', async () => {
    seedViews(['Sprint board', 'My bugs'])
    const onApply = vi.fn<(filters: SavedViewFilters) => void>()
    render(<Harness onApply={onApply} />)

    await waitFor(() => screen.getByRole('button', { name: 'Saved views' }))
    fireEvent.click(screen.getByRole('button', { name: 'Saved views' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'My bugs' }))

    expect(onApply).toHaveBeenCalledWith(EMPTY_FILTERS)
    expect(screen.getByRole('button', { name: 'Saved views' }).textContent).toContain('My bugs')
  })

  test('deletes a view via its trailing action without applying it', async () => {
    seedViews(['Sprint board', 'My bugs'])
    const onApply = vi.fn<(filters: SavedViewFilters) => void>()
    render(<Harness onApply={onApply} />)

    await waitFor(() => screen.getByRole('button', { name: 'Saved views' }))
    fireEvent.click(screen.getByRole('button', { name: 'Saved views' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'My bugs' }))
    onApply.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Saved views' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete view Sprint board' }))

    expect(onApply).not.toHaveBeenCalled()
    expect(screen.queryByRole('menuitem', { name: 'Sprint board' })).toBeNull()
    const saved = sessionStorage.getItem('issue-views-user-a:workspace:PROJ')
    assert.exists(saved, 'Expected persisted issue views')
    expect(JSON.parse(saved)).toHaveLength(1)
  })

  test('deletes a view through the standard keyboard menu action without applying it', async () => {
    seedViews(['Sprint board', 'My bugs'])
    const onApply = vi.fn<(filters: SavedViewFilters) => void>()
    render(<Harness onApply={onApply} />)

    await waitFor(() => screen.getByRole('button', { name: 'Saved views' }))
    const trigger = screen.getByRole('button', { name: 'Saved views' })
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const remove = await screen.findByRole('menuitem', { name: 'Delete view Sprint board' })
    remove.focus()
    fireEvent.keyDown(remove, { key: 'Enter' })
    expect(onApply).not.toHaveBeenCalled()

    expect(screen.queryByRole('menuitem', { name: 'Sprint board' })).toBeNull()
    const saved = sessionStorage.getItem('issue-views-user-a:workspace:PROJ')
    assert.exists(saved, 'Expected persisted issue views')
    expect(JSON.parse(saved)).toHaveLength(1)
  })
})
