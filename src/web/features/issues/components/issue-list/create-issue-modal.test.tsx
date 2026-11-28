// @vitest-environment jsdom

/*
 * PROJ-566 / CD-294: the Description caption must not *wrap* the markdown editor.
 * A <label> with no `for` binds to its first labelable descendant, which inside
 * MarkdownEditor is the toolbar's Bold button — so every click in the editor body
 * was forwarded to Bold and wrapped subsequent typing in `**`.
 */
import { render, screen } from '@testing-library/react'
import { Iterable } from 'effect'
import type { JSX } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import type { TaskStatus } from '@/features/issues/components/board-utils.ts'

import { CreateIssueModal } from './create-issue-modal.tsx'
import { useCreateIssueModal } from './use-create-issue-modal.ts'

const { installIssueMatchMedia } = await vi.hoisted(async () => import('@/features/issues/test/browser.ts'))

// oxlint-disable-next-line unicorn/no-null -- The project DTO has an explicit missing description.
const PROJECTS = [{ id: 'p1', key: 'PROJ', name: 'Projektor', description: null, workspace_slug: 'test-workspace' }]
const NO_TASK_TYPES: Parameters<typeof CreateIssueModal>[0]['taskTypes'] = []
const NO_STATUSES: TaskStatus[] = []

const Harness = (): JSX.Element => {
  const modal = useCreateIssueModal({
    filterProject: '',
    projects: PROJECTS,
  })
  return <CreateIssueModal modal={modal} projects={PROJECTS} taskTypes={NO_TASK_TYPES} statuses={NO_STATUSES} />
}

describe('covers CreateIssueModal — Description caption (PROJ-566)', () => {
  beforeEach(installIssueMatchMedia)

  test('names the editor from its visible caption outside the toolbar', async () => {
    render(<Harness />)

    const caption = screen.getByText('Description')
    const editor = await screen.findByRole('textbox', { name: 'Description' })
    expect(editor.getAttribute('aria-labelledby')).toBe(caption.id)
    expect(caption.contains(editor)).toBe(false)
  })

  test('gives the editor its own accessible name instead', async () => {
    render(<Harness />)
    await expect(screen.findByLabelText('Description')).resolves.toBeInstanceOf(Element)
  })
})

const TWO_PROJECTS = [
  ...PROJECTS,
  // oxlint-disable-next-line unicorn/no-null -- The second project also has no description in the DTO.
  { id: 'p2', key: 'OTHER', name: 'Other', description: null, workspace_slug: 'test-workspace' },
]
const TASK_TYPES = [{ id: 't1', key: 'BUG', name: 'Bug' }]
// oxlint-disable-next-line unicorn/no-null -- An unset status color is represented as null by the API.
const STATUSES: TaskStatus[] = [{ id: 's1', key: 'todo', name: 'To do', category: 'todo', color: null }]

const FieldsHarness = (): JSX.Element => {
  const modal = useCreateIssueModal({
    filterProject: '',
    projects: TWO_PROJECTS,
  })
  return <CreateIssueModal modal={modal} projects={TWO_PROJECTS} taskTypes={TASK_TYPES} statuses={STATUSES} />
}

/*
 * PROJ-566 (same class, other fields): the Project/Priority/Type/Status captions
 * wrapped their <Select>. A <label> with no `for` binds to its first labelable
 * descendant — Select's trigger <button> — and forwards clicks from every
 * non-interactive descendant to it, including the menu's own <li> options.
 */
describe('covers CreateIssueModal — Select field captions (PROJ-566)', () => {
  beforeEach(installIssueMatchMedia)

  test.each(['Project', 'Priority', 'Type', 'Status'])(
    'associates the sibling %s label with its select trigger',
    (caption) => {
      render(<FieldsHarness />)
      const label = screen.getByText<HTMLLabelElement>(caption, { selector: 'label' })
      const trigger = screen.getByRole('combobox', { name: `Select ${caption.toLowerCase()}` })
      expect(label.control).toBe(trigger)
      expect(label.contains(trigger)).toBe(false)
    },
  )

  test('leaves each Select named by its own ariaLabel', () => {
    expect.hasAssertions()
    render(<FieldsHarness />)
    Iterable.forEach(['Select project', 'Select priority', 'Select type', 'Select status'], (name) => {
      expect(screen.getByRole('combobox', { name })).toBeInstanceOf(Element)
    })
  })
})
