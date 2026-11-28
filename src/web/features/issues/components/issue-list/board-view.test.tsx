// @vitest-environment jsdom

/*
 * BoardView — mobile viewport tests (PROJ-417).
 *
 * BoardView disables HTML5 drag-and-drop below 640px (native DnD doesn't work
 * on touch devices) by checking `window.innerWidth` directly in its drag
 * handlers. This exercises that branch with the shared viewport helper,
 * rather than relying on the `max-sm:` CSS classes alone.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { assert, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import type { Issue, TaskStatus } from '@/features/issues/components/board-utils.ts'
import { MOBILE_WIDTH, setViewportWidth } from '@/features/issues/test/viewport.ts'

import { BoardView } from './board-view.tsx'

const { installIssueMatchMedia } = await vi.hoisted(async () => import('@/features/issues/test/browser.ts'))

const TODO_ISSUE: Issue = {
  id: 'i1',
  number: 1,
  title: 'Move me',
  priority: 'high',
  // oxlint-disable-next-line unicorn/no-null -- Issue DTOs represent an unset assignee_id as null.
  assignee_id: null,
  // oxlint-disable-next-line unicorn/no-null -- Issue DTOs represent an unset assignee_name as null.
  assignee_name: null,
  // oxlint-disable-next-line unicorn/no-null -- Issue DTOs represent an unset parent_id as null.
  parent_id: null,
  project_key: 'PROJ',
  project_name: 'Projektor',
  // oxlint-disable-next-line unicorn/no-null -- Issue DTOs represent an unset type_key as null.
  type_key: null,
  // oxlint-disable-next-line unicorn/no-null -- Issue DTOs represent an unset type_name as null.
  type_name: null,
  status_id: 'st-todo',
  status_key: 'todo',
  status_name: 'Todo',
  status_category: 'todo',
  // oxlint-disable-next-line unicorn/no-null -- Issue DTOs represent an unset sprint_id as null.
  sprint_id: null,
  updated_at: 1000,
  created_at: 1000,
  reviewTargets: [],
}

const BOARD_ISSUES = [TODO_ISSUE]

const STATUSES: TaskStatus[] = [
  // oxlint-disable-next-line unicorn/no-null -- The status DTO has no configured color.
  { id: 'st-todo', key: 'todo', name: 'Todo', category: 'todo', color: null },
  {
    id: 'st-in-progress',
    key: 'in_progress',
    name: 'In Progress',
    category: 'in_progress',
    // oxlint-disable-next-line unicorn/no-null -- The status DTO has no configured color.
    color: null,
  },
]

const fakeDataTransfer = function fakeDataTransfer(): {
  setData: (type: string, value: string) => void
  getData: (type: string) => string
} {
  const store = new Map<string, string>()
  return {
    setData: (type: string, val: string): void => {
      store.set(type, val)
    },
    getData: (type: string) => store.get(type) ?? '',
  }
}

const dragStartCard = function dragStartCard(): ReturnType<typeof fakeDataTransfer> {
  const card = screen.getByText('Move me').closest('a')
  assert.exists(card, 'Expected the issue card link')
  const dataTransfer = fakeDataTransfer()
  fireEvent.dragStart(card, { dataTransfer })
  return dataTransfer
}

const dropOnInProgress = function dropOnInProgress(dataTransfer: ReturnType<typeof fakeDataTransfer>): void {
  const inProgressColumn = screen.getByRole('region', { name: 'In Progress column' })
  fireEvent.drop(inProgressColumn, { dataTransfer })
}

describe('covers BoardView — mobile viewport', () => {
  beforeEach(installIssueMatchMedia)

  test('blocks drag-and-drop status changes below 640px', () => {
    const changeStatus = vi.fn<(issueId: string, statusId: string) => void>()
    setViewportWidth(MOBILE_WIDTH)
    render(<BoardView issues={BOARD_ISSUES} statuses={STATUSES} changeStatus={changeStatus} />)

    const dataTransfer = dragStartCard()
    dropOnInProgress(dataTransfer)

    expect(changeStatus).not.toHaveBeenCalled()
  })

  test('allows drag-and-drop status changes at desktop widths', () => {
    const changeStatus = vi.fn<(issueId: string, statusId: string) => void>()
    setViewportWidth(1024)
    render(<BoardView issues={BOARD_ISSUES} statuses={STATUSES} changeStatus={changeStatus} />)

    const dataTransfer = dragStartCard()
    dropOnInProgress(dataTransfer)

    expect(changeStatus).toHaveBeenCalledWith('i1', 'st-in-progress')
  })

  test('blocks the drop itself below 640px, even with data already set', () => {
    /* The onDragStart handler already blocks setData below 640px, so the desktop/mobile
     * tests above can't tell whether the drop handler's own width guard does
     * anything. Seed dataTransfer at desktop width, then drop at mobile width
     * to isolate that guard. */
    const changeStatus = vi.fn<(issueId: string, statusId: string) => void>()
    setViewportWidth(1024)
    render(<BoardView issues={BOARD_ISSUES} statuses={STATUSES} changeStatus={changeStatus} />)

    const dataTransfer = dragStartCard()

    setViewportWidth(MOBILE_WIDTH)
    dropOnInProgress(dataTransfer)

    expect(changeStatus).not.toHaveBeenCalled()
  })
})

describe('covers BoardView — mobile status menu (PROJ-416)', () => {
  beforeEach(installIssueMatchMedia)

  test('renders a tap-to-open status menu on each card', () => {
    const changeStatus = vi.fn<(issueId: string, statusId: string) => void>()
    render(<BoardView issues={BOARD_ISSUES} statuses={STATUSES} changeStatus={changeStatus} />)
    expect(screen.getByRole('combobox', { name: 'Change status for issue PROJ-1' })).toBeInstanceOf(Element)
  })

  test('changes status when a different option is chosen from the menu', async () => {
    expect.hasAssertions()
    const changeStatus = vi.fn<(issueId: string, statusId: string) => void>()
    render(<BoardView issues={BOARD_ISSUES} statuses={STATUSES} changeStatus={changeStatus} />)

    fireEvent.click(screen.getByRole('combobox', { name: 'Change status for issue PROJ-1' }))
    const option = await screen.findByRole('option', { name: 'In Progress' })
    fireEvent.pointerDown(option, { pointerType: 'mouse' })
    fireEvent.click(option)

    await waitFor(() => {
      expect(changeStatus).toHaveBeenCalledWith('i1', 'st-in-progress')
    })
  })

  test("renders the status menu outside the card's link, not nested inside it", () => {
    /*
     * The whole card body is a draggable <a> (desktop DnD target); nesting an
     * interactive Select inside it would be invalid HTML (no interactive
     * descendants in an <a>) and would risk taps on the menu also triggering
     * navigation. The status menu must be a sibling of the <a>, not a child.
     */
    const changeStatus = vi.fn<(issueId: string, statusId: string) => void>()
    render(<BoardView issues={BOARD_ISSUES} statuses={STATUSES} changeStatus={changeStatus} />)

    const link = screen.getByText('Move me').closest('a')
    assert.exists(link, 'Expected the issue card link')
    const trigger = screen.getByRole('combobox', { name: 'Change status for issue PROJ-1' })

    expect(link.contains(trigger)).toBe(false)
  })
})
