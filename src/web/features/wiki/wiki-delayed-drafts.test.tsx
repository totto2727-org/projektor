// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { saveWikiPage, saveWikiDraft, discardWikiDraft, getWikiPage } from './actions.ts'
import { seed, seedRecoverableDraft, debounce, timers, flushWikiEvent } from './wiki-client-test-fixture.ts'
import { WikiPageClient } from './wiki-page-client.tsx'

// Register the shared ServerFn doubles before Vitest imports their React consumers.
const { resetWikiClient } = await vi.hoisted(async () => import('./wiki-client-mocks.ts'))

describe('wiki delayed draft lifecycle', () => {
  afterEach(resetWikiClient)

  test('does not resurrect submitted A when unmounted during publication without newer typing', async () => {
    const publication = Promise.withResolvers<Awaited<ReturnType<typeof saveWikiPage>>>()
    vi.mocked(saveWikiPage).mockReturnValueOnce(publication.promise)
    const view = render(<WikiPageClient initial={seed()} />)
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Submitted A' } })
    await flushWikiEvent(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    })
    view.unmount()
    await flushWikiEvent(() => {
      publication.resolve({ ok: true, value: { draftRevision: 'published-head', ok: true } })
    })
    expect(saveWikiDraft).not.toHaveBeenCalled()
  })

  test('does not resurrect the discarded snapshot when unmounted during deletion', async () => {
    const deletion = Promise.withResolvers<Awaited<ReturnType<typeof discardWikiDraft>>>()
    vi.mocked(discardWikiDraft).mockReturnValueOnce(deletion.promise)
    const view = render(<WikiPageClient initial={seedRecoverableDraft()} />)
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Discarded A' } })
    await flushWikiEvent(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    })
    view.unmount()
    await flushWikiEvent(() => {
      deletion.resolve({ ok: true, value: { ok: true, revision: 'discard-head' } })
    })
    expect(saveWikiDraft).not.toHaveBeenCalled()
  })

  test('serializes autosaves and coalesces B/C behind delayed A using acknowledged revisions', async () => {
    timers()
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof saveWikiDraft>>>()
    vi.mocked(saveWikiDraft).mockReturnValueOnce(pending.promise)
    render(<WikiPageClient initial={seed()} />)
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'A' } })
    await debounce()
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'B' } })
    await debounce()
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'C' } })
    await debounce()
    expect(saveWikiDraft).toHaveBeenCalledOnce()
    await flushWikiEvent(() => {
      pending.resolve({ ok: true, value: { ok: true, pageId: 'page', revision: 'A-revision', updatedAt: 1 } })
    })
    expect(saveWikiDraft).toHaveBeenCalledTimes(2)
    expect(saveWikiDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: 'C', expectedDraftRevision: 'A-revision' }),
    )
  })

  test('keeps failed autosaves unacknowledged without blindly retrying on leave', async () => {
    timers()
    vi.mocked(saveWikiDraft).mockResolvedValueOnce({ message: 'Unavailable', ok: false, status: 503 })
    const view = render(<WikiPageClient initial={seed()} />)
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Keep A' } })
    await debounce()
    expect(screen.getByText(/Autosave did not complete/u)).toBeInstanceOf(Element)
    await flushWikiEvent(() => {
      view.unmount()
    })
    expect(saveWikiDraft).toHaveBeenCalledOnce()
    expect(saveWikiDraft).toHaveBeenLastCalledWith(
      // oxlint-disable-next-line unicorn/no-null -- A draft mutation must send an explicit no-head precondition.
      expect.objectContaining({ content: 'Keep A', expectedDraftRevision: null }),
    )
  })
})

describe('publication and draft head acknowledgments', () => {
  afterEach(resetWikiClient)

  test('waits for autosave before publication and keeps newer typing after delayed publication', async () => {
    timers()
    const draft = Promise.withResolvers<Awaited<ReturnType<typeof saveWikiDraft>>>()
    const publication = Promise.withResolvers<Awaited<ReturnType<typeof saveWikiPage>>>()
    vi.mocked(saveWikiDraft).mockReturnValueOnce(draft.promise)
    vi.mocked(saveWikiPage).mockReturnValueOnce(publication.promise)
    const initial = seed()
    vi.mocked(getWikiPage).mockResolvedValue({
      ok: true,
      value: {
        ...initial.page,

        content: 'A',
        revisionId: 'published-page',
      },
    })
    render(<WikiPageClient initial={initial} />)
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'A' } })
    await debounce()
    await flushWikiEvent(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    })
    expect(saveWikiPage).not.toHaveBeenCalled()
    await flushWikiEvent(() => {
      draft.resolve({ ok: true, value: { ok: true, pageId: 'page', revision: 'A-head', updatedAt: 1 } })
    })
    expect(saveWikiPage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ content: 'A', expectedDraftRevision: 'A-head' }),
    )
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Newer B' } })
    await flushWikiEvent(() => {
      publication.resolve({ ok: true, value: { draftRevision: 'published-head', ok: true } })
    })
    expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('Newer B')
    await debounce()
    expect(saveWikiDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({
        baseRevisionId: 'published-page',
        content: 'Newer B',
        expectedDraftRevision: 'published-head',
      }),
    )
  })

  test('drops queued typing when publication cannot acknowledge the draft head', async () => {
    timers()
    const publication = Promise.withResolvers<Awaited<ReturnType<typeof saveWikiPage>>>()
    vi.mocked(saveWikiPage).mockReturnValueOnce(publication.promise)
    const initial = seed()
    vi.mocked(getWikiPage).mockResolvedValue({
      ok: true,
      value: {
        ...initial.page,

        content: 'A',
        revisionId: 'published-page',
      },
    })
    render(<WikiPageClient initial={initial} />)
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'A' } })
    await flushWikiEvent(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    })
    expect(saveWikiPage).toHaveBeenCalledOnce()
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'B' } })
    await debounce()
    expect(saveWikiDraft).not.toHaveBeenCalled()
    await flushWikiEvent(() => {
      // oxlint-disable-next-line unicorn/no-null -- A publication can succeed without acknowledging a draft head.
      publication.resolve({ ok: true, value: { draftRevision: null, ok: true } })
    })
    expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('B')
    expect(saveWikiDraft).not.toHaveBeenCalled()
  })
})

describe('unmount and discard during pending saves', () => {
  afterEach(resetWikiClient)

  test('flushes newer typing on unmount after pending publication without resurrecting the submitted snapshot', async () => {
    const publication = Promise.withResolvers<Awaited<ReturnType<typeof saveWikiPage>>>()
    vi.mocked(saveWikiPage).mockReturnValueOnce(publication.promise)
    const view = render(<WikiPageClient initial={seed()} />)
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Submitted A' } })
    await flushWikiEvent(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    })
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Leaving B' } })
    view.unmount()
    expect(saveWikiDraft).not.toHaveBeenCalled()
    await flushWikiEvent(() => {
      publication.resolve({ ok: true, value: { draftRevision: 'published-head', ok: true } })
    })
    expect(saveWikiDraft).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ content: 'Leaving B', expectedDraftRevision: 'published-head' }),
    )
  })

  test('keeps text and the restore choice when a delayed discard fails', async () => {
    timers()
    const deletion = Promise.withResolvers<Awaited<ReturnType<typeof discardWikiDraft>>>()
    vi.mocked(discardWikiDraft).mockReturnValueOnce(deletion.promise)
    render(<WikiPageClient initial={seedRecoverableDraft()} />)
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Local A' } })
    await flushWikiEvent(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    })
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Local B' } })
    await debounce()
    expect(saveWikiDraft).not.toHaveBeenCalled()
    await flushWikiEvent(() => {
      deletion.resolve({ message: 'Unavailable', ok: false, status: 503 })
    })
    expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('Local B')
    expect(screen.getByRole('button', { name: 'Restore' })).toBeInstanceOf(Element)
    expect(screen.getByText(/Save failed/u)).toBeInstanceOf(Element)
    expect(saveWikiDraft).not.toHaveBeenCalled()
  })

  test('preserves newer local typing when discard succeeds, then autosaves it under the new head', async () => {
    timers()
    const deletion = Promise.withResolvers<Awaited<ReturnType<typeof discardWikiDraft>>>()
    vi.mocked(discardWikiDraft).mockReturnValueOnce(deletion.promise)
    render(<WikiPageClient initial={seedRecoverableDraft()} />)
    await flushWikiEvent(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    })
    expect(screen.getByRole('button', { name: 'Discard' }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Newer B' } })
    await flushWikiEvent(() => {
      deletion.resolve({ ok: true, value: { ok: true, revision: 'discard-head' } })
    })
    expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('Newer B')
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull()
    await debounce()
    expect(saveWikiDraft).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'Newer B', expectedDraftRevision: 'discard-head' }),
    )
  })
})
