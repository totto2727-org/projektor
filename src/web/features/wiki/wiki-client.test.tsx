// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { createWikiPage } from './actions.ts'
import { seed } from './wiki-client-test-fixture.ts'
import { WikiPageClient } from './wiki-page-client.tsx'
import { UndoToastView } from './wiki-undo-toast.tsx'

// Register the shared ServerFn doubles before Vitest imports their React consumers.
const { resetWikiClient } = await vi.hoisted(async () => import('./wiki-client-mocks.ts'))

const createFields = (): { title: string; slug: string; content: string } => ({
  title: screen.getByLabelText<HTMLInputElement>('Title *').value,
  slug: screen.getByLabelText<HTMLInputElement>('Slug').value,
  content: screen.getByLabelText<HTMLTextAreaElement>('Markdown').value,
})
const firstToast = { id: 'first', message: 'First', undo: vi.fn<() => Promise<string>>().mockResolvedValue('guide') }
const secondToast = { ...firstToast, id: 'second', message: 'Second' }
describe('wiki page client', () => {
  afterEach(resetWikiClient)

  test('keeps a manually edited slug and retries a failed page creation', async () => {
    expect.hasAssertions()
    vi.mocked(createWikiPage).mockResolvedValueOnce({ ok: false, message: 'Create denied', status: 403 })
    render(<WikiPageClient initial={seed('create')} />)
    fireEvent.change(screen.getByLabelText('Title *'), { target: { value: 'Original title' } })
    expect(screen.getByLabelText<HTMLInputElement>('Slug').value).toBe('original-title')
    fireEvent.change(screen.getByLabelText('Slug'), { target: { value: 'custom-slug' } })
    fireEvent.change(screen.getByLabelText('Title *'), { target: { value: 'Changed title' } })
    expect(screen.getByLabelText<HTMLInputElement>('Slug').value).toBe('custom-slug')
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Draft content' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create page' }))
    await waitFor(() => {
      expect({
        error: screen.getByRole('alert').textContent.includes('Create denied'),
        ...createFields(),
        request: vi.mocked(createWikiPage).mock.lastCall,
      }).toStrictEqual({
        error: true,
        title: 'Changed title',
        slug: 'custom-slug',
        content: 'Draft content',
        request: [
          {
            workspaceSlug: 'team',
            projectId: undefined,
            title: 'Changed title',
            slug: 'custom-slug',
            content: 'Draft content',
          },
        ],
      })
    })
    vi.mocked(createWikiPage).mockResolvedValueOnce({ ok: false, message: 'Still denied', status: 403 })
    fireEvent.click(screen.getByRole('button', { name: 'Create page' }))
    await waitFor(() => {
      expect({
        denied: screen.getByRole('alert').textContent.includes('Still denied'),
        attempts: vi.mocked(createWikiPage).mock.calls.length,
      }).toStrictEqual({ denied: true, attempts: 2 })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: '+ New page' }))
    expect(createFields()).toStrictEqual({ title: '', slug: '', content: '' })
    fireEvent.change(screen.getByLabelText('Title *'), { target: { value: 'Fresh title' } })
    expect(screen.getByLabelText<HTMLInputElement>('Slug').value).toBe('fresh-title')
  })

  test('clears create content when selecting a template and retains blank content when clearing it', async () => {
    const initial = seed('create')
    initial.templates = [{ id: 'template-id', slug: 'starter', title: 'Starter' }]
    render(<WikiPageClient initial={initial} />)
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Discard this text' } })
    fireEvent.click(screen.getByRole('combobox', { name: 'Seed content from template' }))
    const starter = await screen.findByRole('option', { name: 'Starter' })
    fireEvent.pointerDown(starter, { pointerType: 'mouse' })
    fireEvent.click(starter)
    expect(screen.queryByLabelText('Markdown')).toBeNull()
    fireEvent.click(screen.getByRole('combobox', { name: 'Seed content from template' }))
    const blank = await screen.findByRole('option', { name: 'No template (blank page)' })
    fireEvent.pointerDown(blank, { pointerType: 'mouse' })
    fireEvent.click(blank)
    expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('')
  })

  test('restarts Undo timeout for a new toast and while its action has focus', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const dismiss = vi.fn<() => void>()
    const view = render(<UndoToastView toast={firstToast} onDismiss={dismiss} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    view.rerender(<UndoToastView toast={secondToast} onDismiss={dismiss} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(dismiss).not.toHaveBeenCalled()
    const button = screen.getByRole('button', { name: 'Undo' })
    fireEvent.focus(button)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(dismiss).not.toHaveBeenCalled()
    fireEvent.blur(button, { relatedTarget: document.body })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7999)
    })
    expect(dismiss).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(dismiss).toHaveBeenCalledOnce()
  })
})
