// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Data, DateTime, Function, Iterable } from 'effect'
import type { JSX } from 'react'
import { assert, afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { updateIssue, updateSprint } from '@/features/issues/actions.ts'
import { PointsField } from '@/features/issues/components/issue-inline-editors.tsx'
import { SprintBannerSection } from '@/features/issues/components/issue-list/sprint-banner-section.tsx'
import { parseStoryPoints } from '@/features/issues/lib/story-points.ts'

import type * as Actions from './actions.ts'
import { dateInputToUnix, getStoryPoints, unixToDateInput } from './helpers.ts'
import type { SprintListMode } from './input-schemas.ts'
import { calendarOffset, calendarTimestamp } from './input-schemas.ts'
import { SprintManager } from './sprint-manager.tsx'
import type { Sprint, SprintIssue } from './types.ts'

class SprintTransportError extends Data.TaggedError('SprintTransportError')<{ message: string }> {}

vi.mock(import('@/features/issues/actions.ts'), () => ({
  updateIssue: vi.fn<typeof updateIssue>().mockResolvedValue({ ok: true, value: { ok: true } }),
  updateSprint: vi.fn<typeof updateSprint>().mockResolvedValue({ ok: true, value: { ok: true } }),
}))
const request = vi.hoisted(() => vi.fn<(operation: string, input: unknown) => void>())
const nativeSubmitted = vi.hoisted(() => vi.fn<(previous: unknown, data: FormData) => void>())
const mutation = vi.hoisted(() => vi.fn<() => ReturnType<typeof Actions.editSprint>>())
const creation = vi.hoisted(() => vi.fn<() => ReturnType<typeof Actions.createSprint>>())
vi.mock(import('./actions.ts'), () => ({
  archiveSprint: vi.fn<typeof Actions.archiveSprint>().mockImplementation(async (input) => {
    request('archive', input)
    return mutation()
  }),
  createSprint: vi.fn<typeof Actions.createSprint>().mockImplementation(async (previous, data) => {
    nativeSubmitted(previous, data)
    request('create', Object.fromEntries(data))
    return creation()
  }),
  editSprint: vi.fn<typeof Actions.editSprint>().mockImplementation(async (previous, data) => {
    nativeSubmitted(previous, data)
    request('edit', Object.fromEntries(data))
    return mutation()
  }),
  moveSprintIssues: vi.fn<typeof Actions.moveSprintIssues>().mockImplementation(async (input) => {
    request('move', input)
    const outcome = await mutation()
    return outcome.ok ? { ok: true as const, value: { ok: true as const, count: input.issueIds.length } } : outcome
  }),
  setSprintStatus: vi.fn<typeof Actions.setSprintStatus>().mockImplementation(async (input) => {
    request('status', input)
    return mutation()
  }),
}))
const sprint = (id = 'sprint-a', status: Sprint['status'] = 'active', name = 'Sprint A'): Sprint => ({
  createdAt: 1,
  // oxlint-disable-next-line unicorn/no-null -- The sprint DTO encodes an unscheduled endDate as explicit null.
  endDate: null,
  goal: 'Ship safely',
  id,
  name,
  projectId: 'project-a',
  // oxlint-disable-next-line unicorn/no-null -- The sprint DTO encodes an unscheduled startDate as explicit null.
  startDate: null,
  status,
})
const issue = (id: string, category: string, points: string): SprintIssue => ({
  customFields: [{ key: 'story_points', value: points }],
  id,
  number: 1,
  project_key: 'PROJ',
  sprint_id: 'sprint-a',
  status_category: category,
  title: `Issue ${id}`,
})
const rows = [issue('done', 'done', '5'), issue('open', 'in_progress', '3')]
const localMidnight = DateTime.toEpochSeconds(
  DateTime.makeZonedUnsafe('2026-10-04T00:00:00Z', { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true }),
)
const detail = { ...sprint(), startDate: 1_700_000_000, endDate: 1_701_000_000 }
const emptyIssues: never[] = []
const scope = { projectId: 'project-a', workspaceSlug: 'alpha' }

const sprintManagerView = (
  initialSprints: Sprint[] = [sprint()],
  allSprints?: Sprint[],
  mode?: SprintListMode,
): JSX.Element => (
  <SprintManager
    projectId={scope.projectId}
    workspaceSlug={scope.workspaceSlug}
    initialIssues={rows}
    initialSprints={initialSprints}
    allSprints={allSprints}
    mode={mode}
  />
)

const openSprintCreation = function openSprintCreation(): void {
  const initialSprints: Sprint[] = []
  render(sprintManagerView(initialSprints))
  fireEvent.click(screen.getByRole('button', { name: '+ New sprint' }))
}

const setUp = (): void => {
  request.mockReset()
  nativeSubmitted.mockReset()
  mutation.mockReset()
  creation.mockReset()
  creation.mockResolvedValue({ ok: true, value: { id: 'created-id' } })
  mutation.mockResolvedValue({ ok: true, value: { ok: true } })
}

describe('original SprintManager with TanStack schemas and semantic Effront calls', () => {
  beforeEach(setUp)

  afterEach(cleanup)

  test('retains a pending native edit across canonical refresh and closes after the result arrives', async () => {
    expect.hasAssertions()
    const pending = Promise.withResolvers<{ ok: true; value: { ok: true } }>()
    mutation.mockReturnValueOnce(pending.promise)
    const view = render(sprintManagerView())
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Submitted draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save sprint' }))
    await waitFor(() => {
      expect(request).toHaveBeenCalledOnce()
    })
    const refreshedSprints = [sprint('sprint-a', 'active', 'Canonical refresh')]
    view.rerender(sprintManagerView(refreshedSprints))
    const name = screen.getByLabelText<HTMLInputElement>('Name *')
    expect(name.value).toBe('Submitted draft')
    expect(name.disabled).toBe(true)
    expect(screen.getAllByText('Canonical refresh')).toHaveLength(2)
    await act(async () => {
      pending.resolve({ ok: true, value: { ok: true } })
      await pending.promise
    })
    await waitFor(() => {
      expect(screen.queryByLabelText('Name *')).toBeNull()
    })
    expect(screen.getAllByText('Canonical refresh')).toHaveLength(2)
    expect(request).toHaveBeenCalledOnce()
  })

  test('releases pending status and archive controls after rejected requests for a safe retry', async () => {
    expect.hasAssertions()
    mutation.mockRejectedValueOnce(new SprintTransportError({ message: 'Status transport failure' }))
    const plannedSprints = [sprint('sprint-a', 'planned')]
    render(sprintManagerView(plannedSprints))
    fireEvent.click(screen.getByRole('button', { name: 'Start sprint' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Status transport failure')
    })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Start sprint' }).disabled).toBe(false)
    mutation.mockRejectedValueOnce(new SprintTransportError({ message: 'Archive transport failure' }))
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, archive' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Archive transport failure')
    })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Yes, archive' }).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Yes, archive' }))
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Yes, archive' })).toBeNull()
    })
  })

  test('keeps native create drafts and exposes typed failure until a successful retry', async () => {
    expect.hasAssertions()
    creation.mockResolvedValueOnce({ message: 'Sprint conflict', ok: false, status: 409 })
    openSprintCreation()
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Retry iteration' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create sprint' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Sprint conflict')
    })
    expect(screen.getByLabelText<HTMLInputElement>('Name *').value).toBe('Retry iteration')
    fireEvent.click(screen.getByRole('button', { name: 'Create sprint' }))
    await waitFor(() => {
      expect(screen.queryByLabelText('Name *')).toBeNull()
    })
    expect(nativeSubmitted.mock.calls[1][0]).toMatchObject({ ok: false, status: 409 })
  })
})

describe('sprint navigation and SSR rows', () => {
  beforeEach(setUp)

  afterEach(cleanup)

  test('uses native scoped status links and canonical selected rows without wiping a same-URL draft', () => {
    expect.hasAssertions()
    const planned = sprint('sprint-b', 'planned', 'Planned row')
    const active = sprint()
    const history = sprint('sprint-c', 'completed', 'Historical row')
    const plannedSprints = [planned]
    const allSprints = [active, planned, history]
    const view = render(sprintManagerView(plannedSprints, allSprints, 'planned'))
    Iterable.forEach(
      [
        ['All', 'all'],
        ['Planned', 'planned'],
        ['Active', 'active'],
        ['History', 'completed'],
      ],
      ([label, status]) => {
        const link = screen.getByRole('link', { name: label })
        const linkHref = link.getAttribute('href')
        assert.exists(linkHref, 'Expected a link destination')
        const target = new URL(linkHref, 'https://front.example')
        expect(target.pathname).toBe('/sprints')
        expect(target.searchParams.get('status')).toBe(status)
        expect(target.searchParams.get('projectId')).toBe('project-a')
        expect(target.searchParams.get('workspace')).toBe('alpha')
      },
    )
    expect(screen.getByRole('link', { name: 'Planned' }).getAttribute('aria-current')).toBe('page')
    expect(screen.queryByRole('button', { name: 'Complete sprint' })).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Start sprint' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Draft retained' } })
    const refreshedPlannedSprints = [{ ...planned, name: 'Refreshed planned row' }]
    const refreshedAllSprints = [active, { ...planned, name: 'Refreshed planned row' }, history]
    view.rerender(sprintManagerView(refreshedPlannedSprints, refreshedAllSprints, 'planned'))
    expect({
      canonical: screen.getByText('Refreshed planned row') instanceof Element,
      draft: screen.getByLabelText<HTMLInputElement>('Name *').value,
    }).toStrictEqual({ canonical: true, draft: 'Draft retained' })
    expect(request).not.toHaveBeenCalled()
  })

  test('renders canonical SSR issues and velocity without primary browser requests', () => {
    const completedSprints = [sprint('sprint-a', 'completed')]
    render(sprintManagerView(completedSprints))
    expect(screen.getByRole('heading', { name: 'Velocity' })).toBeInstanceOf(Element)
    expect(screen.getAllByText('5').length).toBeGreaterThan(0)
    expect(screen.getByRole('link', { name: 'View issues →' }).getAttribute('href')).toContain('sprintId=sprint-a')
    expect(request).not.toHaveBeenCalled()
  })

  test('adopts same-URL rows without erasing active create fields owned by TanStack', () => {
    const view = render(sprintManagerView())
    fireEvent.click(screen.getByRole('button', { name: '+ New sprint' }))
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Unsaved iteration' } })
    fireEvent.change(screen.getByLabelText('Goal (optional)'), {
      target: { value: 'Unsaved goal' },
    })
    const refreshedSprints = [
      sprint('sprint-a', 'active', 'Canonical A'),
      sprint('sprint-b', 'planned', 'New server sprint'),
    ]
    view.rerender(sprintManagerView(refreshedSprints))
    expect(screen.getByText('Canonical A')).toBeInstanceOf(Element)
    expect(screen.getByText('New server sprint')).toBeInstanceOf(Element)
    expect(screen.getByLabelText<HTMLInputElement>('Name *').value).toBe('Unsaved iteration')
    expect(screen.getByLabelText<HTMLInputElement>('Goal (optional)').value).toBe('Unsaved goal')
  })
})

describe('sprint form submissions', () => {
  beforeEach(setUp)

  afterEach(cleanup)

  test('preserves edit drafts and sends semantic calendar values plus their original local offsets', async () => {
    expect.hasAssertions()
    const view = render(sprintManagerView())
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Local edit' } })
    fireEvent.change(screen.getByLabelText('Start date (optional)'), {
      target: { value: '2026-10-01' },
    })
    const refreshedSprints = [sprint('sprint-a', 'active', 'Canonical title')]
    view.rerender(sprintManagerView(refreshedSprints))
    expect(screen.getByLabelText<HTMLInputElement>('Name *').value).toBe('Local edit')
    fireEvent.click(screen.getByRole('button', { name: 'Save sprint' }))
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('edit', {
        ...scope,
        sprintId: 'sprint-a',
        name: 'Local edit',
        goal: 'Ship safely',
        start: '2026-10-01',
        end: '',
        startOffset: String(calendarOffset('2026-10-01')),
        endOffset: '0',
      })
    })
  })

  test('creates from original fields and lets canonical props, not a {id} response, own the list', async () => {
    expect.hasAssertions()
    creation.mockResolvedValueOnce({ ok: true, value: { id: 'created-id' } })
    openSprintCreation()
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: '  Sprint 2 ' } })
    fireEvent.change(screen.getByLabelText('Start date (optional)'), {
      target: { value: '2026-10-04' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create sprint' }))
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('create', {
        ...scope,
        name: '  Sprint 2 ',
        goal: '',
        start: '2026-10-04',
        end: '',
        startOffset: String(calendarOffset('2026-10-04')),
        endOffset: '0',
      })
    })
    await waitFor(() => {
      expect(screen.queryByLabelText('Name *')).toBeNull()
    })
    expect(nativeSubmitted).toHaveBeenCalledWith(undefined, expect.any(FormData))
    expect(screen.queryByText('created-id')).toBeNull()
  })

  test('uses shared Standard Schema for whitespace names and reversed dates, without manual validation', async () => {
    expect.hasAssertions()
    openSprintCreation()
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: '   ' } })
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Create sprint' }).disabled).toBe(true)
    })
    expect(screen.getByRole('alert').textContent).toContain('Name is required')
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Sprint' } })
    fireEvent.change(screen.getByLabelText('Start date (optional)'), {
      target: { value: '2026-10-04' },
    })
    fireEvent.change(screen.getByLabelText('End date (optional)'), {
      target: { value: '2026-10-01' },
    })
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('End date')
    })
    expect(request).not.toHaveBeenCalled()
  })
})

describe('sprint status and archive transitions', () => {
  beforeEach(setUp)

  afterEach(cleanup)

  test('retains failed completion confirmation and original completed issues/story-point summary', async () => {
    expect.hasAssertions()
    render(sprintManagerView())
    fireEvent.click(screen.getByRole('button', { name: 'Complete sprint' }))
    expect(request).not.toHaveBeenCalled()
    mutation.mockResolvedValueOnce({ message: 'Completion denied', ok: false, status: 403 })
    fireEvent.click(screen.getByRole('button', { name: 'Yes, complete' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Completion denied')
    })
    expect(screen.queryByText('Sprint complete: Sprint A')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Yes, complete' }))
    await waitFor(() => {
      expect(screen.getByText('Sprint complete: Sprint A')).toBeInstanceOf(Element)
    })
    expect(screen.getAllByText('5/8')).toHaveLength(2)
    expect(screen.getByRole('link', { name: 'Issue done' }).getAttribute('href')).toContain(
      '/projects/PROJ/issues/1/issue-done?workspace=alpha',
    )
    expect(request).toHaveBeenLastCalledWith('status', {
      ...scope,
      sprintId: 'sprint-a',
      status: 'completed',
    })
  })

  test('starts planned sprints, moves the initially selected incomplete issues, and confirms archive', async () => {
    expect.hasAssertions()
    const plannedSprints = [sprint('sprint-a', 'planned'), sprint('sprint-b', 'planned', 'Destination')]
    const view = render(sprintManagerView(plannedSprints))
    fireEvent.click(screen.getAllByRole('button', { name: 'Start sprint' })[0])
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('status', {
        ...scope,
        sprintId: 'sprint-a',
        status: 'active',
      })
    })
    const startedSprints = [sprint(), sprint('sprint-b', 'planned', 'Destination')]
    view.rerender(sprintManagerView(startedSprints))
    fireEvent.click(screen.getAllByRole('button', { name: 'Move issues' })[0])
    fireEvent.change(screen.getByLabelText('Destination'), { target: { value: 'sprint-b' } })
    fireEvent.click(screen.getByRole('button', { name: 'Move 1 issues' }))
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('move', {
        ...scope,
        sprintId: 'sprint-a',
        targetId: 'sprint-b',
        issueIds: ['open'],
      })
    })
    const count = request.mock.calls.length
    fireEvent.click(screen.getAllByRole('button', { name: 'Archive' })[0])
    expect(request).toHaveBeenCalledTimes(count)
    fireEvent.click(screen.getByRole('button', { name: 'Yes, archive' }))
    await waitFor(() => {
      expect(request).toHaveBeenLastCalledWith('archive', { ...scope, sprintId: 'sprint-a' })
    })
  })
})

describe('issue fields and sprint dates', () => {
  beforeEach(setUp)

  afterEach(cleanup)

  test.each([
    // oxlint-disable-next-line unicorn/no-null -- Clearing the stored story points sends an explicit null in the issue patch.
    ['', null],
    ['0', '0'],
  ])('patches stored story points from input %j', async (input, expected) => {
    expect.hasAssertions()
    render(<PointsField issueId='i' workspaceSlug='alpha' storyPointsValue='3' />)
    fireEvent.click(screen.getByTitle('Edit story points'))
    const field = screen.getByLabelText('Story points')
    fireEvent.input(field, { target: { value: input } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => {
      expect(updateIssue).toHaveBeenCalledWith({
        workspaceSlug: 'alpha',
        issueId: 'i',
        patch: { customFields: { story_points: expected } },
      })
    })
  })

  test.each([
    // oxlint-disable-next-line unicorn/no-null -- Clearing the start date must leave the end timestamp intact.
    ['Start date', 'End date', { startDate: null, endDate: localMidnight }],
    // oxlint-disable-next-line unicorn/no-null -- Clearing the end date must leave the start timestamp intact.
    ['End date', 'Start date', { startDate: localMidnight, endDate: null }],
  ] as const)('clears the stored %s and submits the other local date', async (clear, other, dates) => {
    expect.hasAssertions()
    render(
      <SprintBannerSection
        filterSprintId={detail.id}
        sprintDetail={detail}
        issues={emptyIssues}
        workspaceSlug='alpha'
        setFilterSprintId={Function.constVoid}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.input(screen.getByLabelText(clear), { target: { value: '' } })
    fireEvent.input(screen.getByLabelText(other), { target: { value: '2026-10-04' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(updateSprint).toHaveBeenCalledWith({
        sprintId: detail.id,
        workspaceSlug: 'alpha',
        patch: {
          name: detail.name,
          status: detail.status,
          goal: detail.goal,
          ...dates,
        },
      })
    })
  })

  test('preserves timezone-safe timestamps and original story-point parsing', () => {
    const timestamp = dateInputToUnix('2026-10-04')
    expect(timestamp).toBe(localMidnight)
    expect(['', 'invalid'].map((value) => dateInputToUnix(value))).toStrictEqual([undefined, undefined])
    expect(['', 'invalid', '3.5 pts', '0'].map((value) => parseStoryPoints(value))).toStrictEqual([
      undefined,
      undefined,
      3.5,
      0,
    ])
    expect({
      date: unixToDateInput(timestamp),
      seconds: calendarTimestamp('2026-10-04', calendarOffset('2026-10-04')),
    }).toStrictEqual({ date: '2026-10-04', seconds: timestamp })
    expect(getStoryPoints(issue('x', 'done', 'no-points'))).toBe(0)
  })
})
