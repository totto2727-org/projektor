// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Data, Function } from 'effect'
import type { ReactElement } from 'react'
import { assert, afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { navigateFeature } from '@/features/wiki/navigation.ts'

import type * as Actions from './actions.ts'
import {
  createFeedbackSource,
  markFeedbackReviewed,
  revokeFeedbackSource,
  rotateFeedbackSourceToken,
} from './actions.ts'
import { FeedbackList } from './feedback-list.tsx'
import type { Feedback } from './feedback-list.tsx'
import { FeedbackSourceDetail } from './feedback-source-detail.tsx'
import { FeedbackSourceSettings } from './feedback-source-settings.tsx'
import type { FeedbackSource } from './feedback-source-settings.tsx'
import { NewSourceModal } from './new-source-modal.tsx'

class FeedbackTransportError extends Data.TaggedError('FeedbackTransportError')<{ message: string }> {}

vi.mock(import('@/features/wiki/navigation.ts'), () => ({ navigateFeature: vi.fn<typeof navigateFeature>() }))

vi.mock(import('./actions.ts'), () => ({
  markFeedbackReviewed: vi.fn<typeof Actions.markFeedbackReviewed>(),
  revokeFeedbackSource: vi.fn<typeof Actions.revokeFeedbackSource>(),
  rotateFeedbackSourceToken: vi.fn<typeof Actions.rotateFeedbackSourceToken>(),
  setFeedbackSourceActive: vi.fn<typeof Actions.setFeedbackSourceActive>(),
  createFeedbackSource: vi.fn<typeof Actions.createFeedbackSource>(),
  convertFeedbackToIssue: vi.fn<typeof Actions.convertFeedbackToIssue>(),
  markSelectedFeedbackReviewed: vi.fn<typeof Actions.markSelectedFeedbackReviewed>(),
  convertSelectedFeedbackToIssue: vi.fn<typeof Actions.convertSelectedFeedbackToIssue>(),
}))
const row: Feedback = {
  id: 'row',
  sourceId: 'source',
  // oxlint-disable-next-line unicorn/no-null -- The feedback DTO can omit a source name as null.
  sourceName: null,
  rating: 5,
  ratingScale: 'five_star',
  body: 'Useful feedback',
  submitterLabel: 'Customer',
  sourceUrl: 'https://example.test/page?screen=home',
  appVersion: 'v1',
  status: 'new',
  // oxlint-disable-next-line unicorn/no-null -- Unconverted feedback has no linked issue.
  linkedIssueId: null,
  createdAt: 1,
}
const source: FeedbackSource = {
  id: 'source',
  name: 'Customer feedback',
  // oxlint-disable-next-line unicorn/no-null -- The source has no description.
  description: null,
  isActive: true,
  // oxlint-disable-next-line unicorn/no-null -- Null origins mean no origin restrictions.
  allowedOrigins: null,
  tokenPreview: 'pk_...',
  createdAt: 1,
  // oxlint-disable-next-line unicorn/no-null -- An active source has no revocation timestamp.
  revokedAt: null,
}
const feedbackList = (initialRows: Feedback[] = [row], initialStatus?: string): ReactElement => (
  <FeedbackList
    workspaceSlug='team'
    projectId='project'
    sourceId='source'
    initialRows={initialRows}
    initialStatus={initialStatus}
  />
)
const feedbackSourceDetail = (initialTab?: 'summary'): ReactElement => {
  const fixture = { sources: [source], rows: [row] }
  return (
    <FeedbackSourceDetail
      workspaceSlug='team'
      projectId='project'
      initialSource={source}
      initialSources={fixture.sources}
      initialRows={fixture.rows}
      // oxlint-disable-next-line unicorn/no-null -- The initial SSR summary is unavailable.
      initialSummary={null}
      initialTab={initialTab}
    />
  )
}

const selectFeedbackStatus = async (name: string): Promise<void> => {
  fireEvent.click(screen.getByRole('combobox', { name: 'Status' }))
  const option = await screen.findByRole('option', { name })
  fireEvent.pointerDown(option, { pointerType: 'mouse' })
  fireEvent.click(option)
}

const tearDown = (): void => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
}

describe('feedback hydrated original controls', () => {
  afterEach(tearDown)

  test('creates a source through native action-state FormData and retains its one-time token across refresh', async () => {
    vi.mocked(createFeedbackSource).mockResolvedValue({
      ok: true,
      value: { id: 'source', token: 'new-token' },
    })
    const view = render(<NewSourceModal workspaceSlug='team' projectId='project' onClose={vi.fn<() => void>()} />)
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'New source' } })
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Notes' } })
    const form = screen.getByRole('dialog', { name: 'New feedback source' }).querySelector('form')
    assert(form, 'Missing native source form')
    fireEvent.submit(form)
    await expect(screen.findByText('new-token')).resolves.toBeInstanceOf(Element)
    const [[previous, data]] = vi.mocked(createFeedbackSource).mock.calls
    expect(previous).toBeUndefined()
    expect({
      workspace: data.get('workspaceSlug'),
      project: data.get('projectId'),
      name: data.get('name'),
      description: data.get('description'),
    }).toStrictEqual({ workspace: 'team', project: 'project', name: 'New source', description: 'Notes' })
    view.rerender(<NewSourceModal workspaceSlug='team' projectId='project' onClose={vi.fn<() => void>()} />)
    expect(screen.getByText('new-token')).toBeInstanceOf(Element)
  })

  test('navigates status through the URL and waits for canonical server status props', async () => {
    expect.hasAssertions()
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    )
    const view = render(feedbackList())
    await selectFeedbackStatus('Reviewed')
    await waitFor(() => {
      expect(navigateFeature).toHaveBeenLastCalledWith(
        '/feedback/source?projectId=project&tab=items&workspace=team&status=reviewed',
      )
    })
    expect(screen.getByRole('combobox', { name: 'Status' }).textContent).toContain('All')
    view.rerender(feedbackList([{ ...row, status: 'reviewed' }], 'reviewed'))
    expect(screen.getByRole('combobox', { name: 'Status' }).textContent).toContain('Reviewed')
  })

  test('validates source configuration through TanStack before sending a semantic create action', async () => {
    render(<NewSourceModal workspaceSlug='team' projectId='project' onClose={vi.fn<() => void>()} />)
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'New source' } })
    fireEvent.change(screen.getByLabelText('Allowed origins (one per line, optional)'), {
      target: { value: 'a'.repeat(2001) },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create source' }))
    await expect(screen.findByText('Enter at most 50 origins, each at most 2000 characters.')).resolves.toBeInstanceOf(
      Element,
    )
    expect(screen.getByRole('button', { name: 'Create source' }).hasAttribute('disabled')).toBe(true)
    expect(createFeedbackSource).not.toHaveBeenCalled()
    expect(screen.getByLabelText<HTMLInputElement>('Name *').value).toBe('New source')
  })
})

describe('feedback tab navigation and mutations', () => {
  afterEach(tearDown)

  test('preserves original Arrow/Home/End roving tab keyboard behavior', () => {
    const view = render(feedbackSourceDetail())
    const items = screen.getByRole('tab', { name: 'Items' })
    items.focus()
    fireEvent.keyDown(items, { key: 'ArrowRight' })
    expect(navigateFeature).toHaveBeenLastCalledWith('/feedback/source?projectId=project&workspace=team&tab=summary')
    expect({
      selected: items.getAttribute('aria-selected'),
      summaryFocused: document.activeElement === screen.getByRole('tab', { name: 'Summary' }),
    }).toStrictEqual({ selected: 'true', summaryFocused: true })
    view.rerender(feedbackSourceDetail('summary'))
    expect(screen.getByRole('tab', { name: 'Summary' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Summary' }), { key: 'End' })
    expect({
      destination: vi.mocked(navigateFeature).mock.lastCall,
      settingsLink: screen.getByRole('tab', { name: 'Settings' }).getAttribute('href')?.includes('tab=settings'),
    }).toStrictEqual({
      destination: ['/feedback/source?projectId=project&workspace=team&tab=settings'],
      settingsLink: true,
    })
    expect({
      revokes: vi.mocked(revokeFeedbackSource).mock.calls.length,
      rotations: vi.mocked(rotateFeedbackSourceToken).mock.calls.length,
    }).toStrictEqual({ revokes: 0, rotations: 0 })
  })

  test('does not revoke a source when its danger confirmation is cancelled', () => {
    const confirm = vi.spyOn(globalThis, 'confirm').mockReturnValue(false)
    render(
      <FeedbackSourceSettings
        workspaceSlug='team'
        projectId='project'
        source={source}
        onChanged={vi.fn<() => void>()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Revoke source' }))
    expect(confirm.mock.calls.length).toBeGreaterThan(0)
    expect({
      revokes: vi.mocked(revokeFeedbackSource).mock.calls.length,
      rotations: vi.mocked(rotateFeedbackSourceToken).mock.calls.length,
    }).toStrictEqual({ revokes: 0, rotations: 0 })
    fireEvent.click(screen.getByRole('button', { name: 'Rotate token' }))
    expect(screen.getByText('Rotate? Old token dies.')).toBeInstanceOf(Element)
    fireEvent.click(screen.getByRole('button', { name: 'No' }))
    expect({
      revokes: vi.mocked(revokeFeedbackSource).mock.calls.length,
      rotations: vi.mocked(rotateFeedbackSourceToken).mock.calls.length,
    }).toStrictEqual({ revokes: 0, rotations: 0 })
  })

  test('renders initial rows without client bootstrap and expands original URL context in both responsive trees', () => {
    render(feedbackList())
    expect({
      revokes: vi.mocked(revokeFeedbackSource).mock.calls.length,
      rotations: vi.mocked(rotateFeedbackSourceToken).mock.calls.length,
    }).toStrictEqual({ revokes: 0, rotations: 0 })
    fireEvent.click(screen.getAllByText('Context (1)')[0])
    expect(screen.getAllByText('screen: home')).toHaveLength(2)
    assert.exists(row.sourceUrl, 'Expected the feedback source URL')
    expect(screen.getAllByRole('link', { name: row.sourceUrl })[0].getAttribute('rel')).toBe('noopener noreferrer')
  })

  test('updates reviewed status optimistically and rolls back a failed mutation', async () => {
    const mutation = Promise.withResolvers<Awaited<ReturnType<typeof markFeedbackReviewed>>>()
    vi.mocked(markFeedbackReviewed).mockReturnValueOnce(mutation.promise)
    render(feedbackList())
    fireEvent.click(screen.getAllByText('Mark reviewed')[0])
    expect(markFeedbackReviewed).toHaveBeenCalledOnce()
    expect(screen.getAllByText('reviewed').length).toBeGreaterThan(0)
    await act(async () => {
      mutation.reject(new FeedbackTransportError({ message: 'Denied' }))
      await mutation.promise.catch(Function.constVoid)
    })
    expect(screen.getAllByText('new').length).toBeGreaterThan(0)
    expect(screen.getByRole('alert').textContent).toContain('Denied')
  })

  test('adopts refreshed row DTOs in-place', () => {
    const view = render(feedbackList())
    view.rerender(feedbackList([{ ...row, body: 'Refreshed feedback' }]))
    expect(screen.getAllByText('Refreshed feedback').length).toBeGreaterThan(0)
    expect({
      revokes: vi.mocked(revokeFeedbackSource).mock.calls.length,
      rotations: vi.mocked(rotateFeedbackSourceToken).mock.calls.length,
    }).toStrictEqual({ revokes: 0, rotations: 0 })
  })
})
