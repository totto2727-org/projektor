import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Function, String, Predicate, Effect } from 'effect'
import { afterEach, assert, describe, expect, test, vi } from 'vite-plus/test'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
// @vitest-environment jsdom
import { JSON_NULL } from '#tests/json-null.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import type * as AttachmentActions from '@/attachment-actions.ts'
import { uploadInlineImage } from '@/attachment-actions.ts'

import type * as Actions from './actions.ts'
import {
  createWikiPage,
  discardWikiDraft,
  getWikiDraft,
  getWikiDraftState,
  getWikiPage,
  saveWikiDraft,
  saveWikiPage,
} from './actions.ts'
import { navigateFeature } from './navigation.ts'
import { WikiPageClient } from './wiki-page-client.tsx'
import type { WikiSeed } from './wiki-page-client.tsx'
import { UndoToastView } from './wiki-undo-toast.tsx'

vi.mock(import('@/attachment-actions.ts'), () => ({
  uploadAttachment: vi.fn<typeof AttachmentActions.uploadAttachment>(),
  uploadInlineImage: vi.fn<typeof AttachmentActions.uploadInlineImage>(),
}))

vi.mock(import('./navigation.ts'), () => ({ navigateFeature: vi.fn<typeof navigateFeature>() }))

vi.mock(import('./actions.ts'), () => ({
  createWikiPage: vi.fn<typeof Actions.createWikiPage>(),
  deleteWikiAttachment: vi.fn<typeof Actions.deleteWikiAttachment>(),
  discardWikiDraft: vi
    .fn<typeof Actions.discardWikiDraft>()
    .mockResolvedValue({ ok: true, value: { ok: true, revision: 'discarded' } }),
  duplicateWikiPage: vi.fn<typeof Actions.duplicateWikiPage>(),
  getWikiDraftState: vi
    .fn<typeof Actions.getWikiDraftState>()
    .mockResolvedValue({ ok: true, value: { draft: null, revision: null } }),
  getWikiDraft: vi.fn<typeof Actions.getWikiDraft>().mockResolvedValue({ ok: true, value: null }),
  getWikiPage: vi.fn<typeof Actions.getWikiPage>(),
  getWikiRevisionDiff: vi.fn<typeof Actions.getWikiRevisionDiff>(),
  moveWikiPage: vi.fn<typeof Actions.moveWikiPage>(),
  restoreTrashedWikiPage: vi.fn<typeof Actions.restoreTrashedWikiPage>(),
  restoreWikiRevision: vi.fn<typeof Actions.restoreWikiRevision>(),
  saveWikiDraft: vi
    .fn<typeof Actions.saveWikiDraft>()
    .mockResolvedValue({ ok: true, value: { ok: true, pageId: 'page', revision: 'saved', updatedAt: 1 } }),
  saveWikiPage: vi
    .fn<typeof Actions.saveWikiPage>()
    .mockResolvedValue({ ok: true, value: { draftRevision: 'published', ok: true } }),
  trashWikiPage: vi.fn<typeof Actions.trashWikiPage>(),
  verifyWikiPage: vi.fn<typeof Actions.verifyWikiPage>(),
}))
vi.mock(import('@effront/core/query'), () => ({
  query:
    <Args extends Readonly<unknown[]>, Output>(operation: (...args: Args) => Promise<Output>) =>
    (...args: Args) =>
      Effect.promise(() => operation(...args)),
}))
vi.mock(import('./lazy-markdown-editor.tsx'), () => ({
  LazyMarkdownEditor: ({
    value,
    onChange,
    onImageFile,
  }: {
    value: string
    onChange: (value: string) => void
    onImageFile?: (file: File) => Promise<string | null>
  }) => (
    <>
      <textarea
        aria-label='Markdown'
        value={value}
        onChange={(event) => {
          onChange(event.target.value)
        }}
      />
      <button
        type='button'
        onClick={asyncEventHandler(async () => {
          const url = await onImageFile?.(new File(['image'], 'inline.png', { type: 'image/png' }))
          if (Predicate.isNotNullish(url) && String.isNonEmpty(url)) {
            onChange(`${value}\n![inline](${url})`)
          }
        })}
      >
        Paste inline image
      </button>
    </>
  ),
}))
const seed = function seed(mode: WikiSeed['mode'] = 'edit'): WikiSeed & { page: NonNullable<WikiSeed['page']> } {
  return {
    attachments: [],
    brandName: 'Acme',
    createTitle: '',
    draft: JSON_NULL,
    draftStatus: 'ready',
    filterStatus: '',
    filterTags: '',
    filterType: '',
    filteredPages: [],
    mode,
    page: {
      content: 'Published',
      freshness: JSON_NULL,
      id: 'page',
      owners: [],
      parent_id: JSON_NULL,
      project_id: JSON_NULL,
      revisionId: 'rev',
      slug: 'guide',
      status: JSON_NULL,
      tags: [],
      title: 'Guide',
      type: JSON_NULL,
      updated_at: 1,
      verified_at: JSON_NULL,
      verified_by: JSON_NULL,
      verify_interval: JSON_NULL,
    },
    projectId: '',
    projects: [],
    publicViewer: false,
    revisions: [],
    searchQuery: '',
    searchResults: [],
    slug: 'guide',
    stalePages: [],
    templates: [],
    tree: [],
    workspaceSlug: 'team',
  }
}
const seedRecoverableDraft = function seedRecoverableDraft(): WikiSeed {
  return { ...seed(), draft: { baseRevisionId: 'rev', content: 'Recover me', title: 'Saved', updatedAt: 2 } }
}
const searchResult = function searchResult(): WikiSeed['searchResults'][number] {
  return {
    excerpt: JSON_NULL,
    freshness: JSON_NULL,
    id: 'result',
    project_id: JSON_NULL,
    slug: 'result',
    status: JSON_NULL,
    tags: [],
    title: 'Server search result',
    type: JSON_NULL,
  }
}

describe('wiki page client', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    vi.mocked(saveWikiPage).mockResolvedValue({ ok: true, value: { draftRevision: 'published', ok: true } })
    vi.mocked(saveWikiDraft).mockResolvedValue({
      ok: true,
      value: { ok: true, pageId: 'page', revision: 'saved', updatedAt: 1 },
    })
    vi.mocked(discardWikiDraft).mockResolvedValue({ ok: true, value: { ok: true, revision: 'discarded' } })
  })
  test('keeps a manually edited slug and retries a failed page creation', async () => {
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
      expect(screen.getByRole('alert').textContent).toContain('Create denied')
    })
    expect(screen.getByLabelText<HTMLInputElement>('Title *').value).toBe('Changed title')
    expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('Draft content')
    expect(vi.mocked(createWikiPage)).toHaveBeenCalledWith({
      workspaceSlug: 'team',
      projectId: undefined,
      title: 'Changed title',
      slug: 'custom-slug',
      content: 'Draft content',
    })
    vi.mocked(createWikiPage).mockResolvedValueOnce({ ok: false, message: 'Still denied', status: 403 })
    fireEvent.click(screen.getByRole('button', { name: 'Create page' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Still denied')
    })
    expect(vi.mocked(createWikiPage)).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: '+ New page' }))
    expect(screen.getByLabelText<HTMLInputElement>('Title *').value).toBe('')
    expect(screen.getByLabelText<HTMLInputElement>('Slug').value).toBe('')
    expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('')
    fireEvent.change(screen.getByLabelText('Title *'), { target: { value: 'Fresh title' } })
    expect(screen.getByLabelText<HTMLInputElement>('Slug').value).toBe('fresh-title')
  })

  test('clears create content when selecting a template and retains blank content when clearing it', async () => {
    const initial = { ...seed('create'), templates: [{ id: 'template-id', slug: 'starter', title: 'Starter' }] }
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
    const undo = async (): Promise<string> => 'guide'
    const view = render(<UndoToastView toast={{ id: 'first', message: 'First', undo }} onDismiss={dismiss} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    view.rerender(<UndoToastView toast={{ id: 'second', message: 'Second', undo }} onDismiss={dismiss} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(dismiss).not.toHaveBeenCalled()
    const button = screen.getByRole('button', { name: 'Undo' })
    fireEvent.focus(button)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000)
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

  describe('wiki delayed draft lifecycle', () => {
    const debounce = async function debounce(): Promise<void> {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100)
      })
    }
    const timers = function timers(): void {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    }

    test('does not resurrect submitted A when unmounted during publication without newer typing', async () => {
      const publication = Promise.withResolvers<Awaited<ReturnType<typeof saveWikiPage>>>()
      vi.mocked(saveWikiPage).mockReturnValueOnce(publication.promise)
      const view = render(<WikiPageClient initial={seed()} />)
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Submitted A' } })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      })
      view.unmount()
      await act(async () => {
        publication.resolve({ ok: true, value: { draftRevision: 'published-head', ok: true } })
      })
      expect(saveWikiDraft).not.toHaveBeenCalled()
    })

    test('does not resurrect the discarded snapshot when unmounted during deletion', async () => {
      const deletion = Promise.withResolvers<Awaited<ReturnType<typeof discardWikiDraft>>>()
      vi.mocked(discardWikiDraft).mockReturnValueOnce(deletion.promise)
      const view = render(<WikiPageClient initial={seedRecoverableDraft()} />)
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Discarded A' } })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
      })
      view.unmount()
      await act(async () => {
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
      await act(async () => {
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
      await act(async () => {
        view.unmount()
      })
      expect(saveWikiDraft).toHaveBeenCalledOnce()
      expect(saveWikiDraft).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: 'Keep A', expectedDraftRevision: JSON_NULL }),
      )
    })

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
          project_id: initial.page.project_id ?? JSON_NULL,
          content: 'A',
          revisionId: 'published-page',
        },
      })
      render(<WikiPageClient initial={initial} />)
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'A' } })
      await debounce()
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      })
      expect(saveWikiPage).not.toHaveBeenCalled()
      await act(async () => {
        draft.resolve({ ok: true, value: { ok: true, pageId: 'page', revision: 'A-head', updatedAt: 1 } })
      })
      expect(saveWikiPage).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ content: 'A', expectedDraftRevision: 'A-head' }),
      )
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Newer B' } })
      await act(async () => {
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
          project_id: initial.page.project_id ?? JSON_NULL,
          content: 'A',
          revisionId: 'published-page',
        },
      })
      render(<WikiPageClient initial={initial} />)
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'A' } })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      })
      expect(saveWikiPage).toHaveBeenCalledOnce()
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'B' } })
      await debounce()
      expect(saveWikiDraft).not.toHaveBeenCalled()
      await act(async () => {
        publication.resolve({ ok: true, value: { draftRevision: null, ok: true } })
      })
      expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('B')
      expect(saveWikiDraft).not.toHaveBeenCalled()
    })

    test('flushes newer typing on unmount after pending publication without resurrecting the submitted snapshot', async () => {
      const publication = Promise.withResolvers<Awaited<ReturnType<typeof saveWikiPage>>>()
      vi.mocked(saveWikiPage).mockReturnValueOnce(publication.promise)
      const view = render(<WikiPageClient initial={seed()} />)
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Submitted A' } })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      })
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Leaving B' } })
      view.unmount()
      expect(saveWikiDraft).not.toHaveBeenCalled()
      await act(async () => {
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
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
      })
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Local B' } })
      await debounce()
      expect(saveWikiDraft).not.toHaveBeenCalled()
      await act(async () => {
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
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
      })
      expect(screen.getByRole('button', { name: 'Discard' }).hasAttribute('disabled')).toBe(true)
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Newer B' } })
      await act(async () => {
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
  describe('wiki server prop adoption', () => {
    test('keeps the mobile page-tree backdrop aligned below the header and below the drawer', () => {
      const { container } = render(<WikiPageClient initial={seed()} />)
      const stylesheet = container.querySelector('style')?.sheet
      const mobileRules = [...(stylesheet?.cssRules ?? [])].find(
        (rule) =>
          rule instanceof CSSMediaRule &&
          rule.conditionText === '(max-width: 640px)' &&
          [...rule.cssRules].some((child) => (child as CSSStyleRule).selectorText === '.wiki-sidebar'),
      ) as CSSMediaRule | undefined
      const sidebar = [...(mobileRules?.cssRules ?? [])].find(
        (rule) => (rule as CSSStyleRule).selectorText === '.wiki-sidebar',
      ) as CSSStyleRule | undefined
      const backdrop = [...(mobileRules?.cssRules ?? [])].find(
        (rule) => (rule as CSSStyleRule).selectorText === '.wiki-drawer-overlay',
      ) as CSSStyleRule | undefined
      /*
       * Jsdom exposes the authored CSS geometry, not a visual layout. Worker/browser
       * acceptance checks the actual header pixels and stacking in the mobile viewport.
       */
      expect(sidebar?.style.getPropertyValue('top')).toBe('var(--topbar-height, 0px)')
      expect(backdrop?.style.getPropertyValue('inset')).toBe('var(--topbar-height, 0px) 0 0')
      expect(backdrop?.style.getPropertyValue('z-index')).toBe('30')
      expect(sidebar?.style.getPropertyValue('z-index')).toBe('31')
      // Both stay below the shell header's z40, including the drawer's shadow.
    })

    test('restores focus to the page action trigger after keyboard dismissal', () => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query.includes('max-width'),
        media: query,
        addEventListener: Function.constVoid,
        removeEventListener: Function.constVoid,
      }))
      render(<WikiPageClient initial={seed('read')} />)
      const trigger = screen.getByRole('button', { name: 'More page actions' })
      fireEvent.click(trigger)
      const childAction = screen.getByRole('menuitem', { name: '+ Child page' })
      const moveAction = screen.getByRole('menuitem', { name: 'Move' })
      childAction.focus()
      fireEvent.keyDown(document, { key: 'ArrowDown' })
      expect(document.activeElement).toBe(moveAction)
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('menu')).toBeNull()
      expect(document.activeElement).toBe(trigger)
    })

    test('preserves mobile page-tree focus restoration and Escape/backdrop dismissal', () => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query.includes('max-width'),
        media: query,
        addEventListener: Function.constVoid,
        removeEventListener: Function.constVoid,
      }))
      const { container } = render(<WikiPageClient initial={seed()} />)
      const trigger = screen.getByRole('button', { name: 'Pages' })
      const sidebar = container.querySelector<HTMLElement>('#wiki-page-tree')
      const backdrop = container.querySelector<HTMLElement>('.wiki-drawer-overlay')
      assert.isNotNull(sidebar)
      assert.isNotNull(backdrop)
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      fireEvent.click(trigger)
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(sidebar.contains(document.activeElement)).toBe(true)
      expect(backdrop.classList.contains('wiki-drawer-overlay-open')).toBe(true)
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(trigger)
      fireEvent.click(trigger)
      fireEvent.click(backdrop)
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(backdrop.classList.contains('wiki-drawer-overlay-open')).toBe(false)
      expect(document.activeElement).toBe(trigger)
    })

    test('submits search and filters through native GET and renders refreshed server result arrays directly', async () => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      const result = searchResult()
      const initial = {
        ...seed(),
        mode: 'read' as const,
        searchQuery: 'old',
        searchResults: [result],
      }
      const view = render(<WikiPageClient initial={initial} />)
      fireEvent.change(screen.getByLabelText('Search wiki pages'), { target: { value: 'new' } })
      fireEvent.change(screen.getByLabelText('Filter wiki pages by tags'), {
        target: { value: 'docs' },
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000)
      })
      const form = view.container.querySelector<HTMLFormElement>('form[method="get"]')
      if (!form) {
        throw new Error('Missing native Wiki search form')
      }
      expect(form.getAttribute('action')).toBe('/wiki/guide')
      const data = new FormData(form)
      expect(data.get('q')).toBe('new')
      expect(data.get('tags')).toBe('docs')
      expect(data.get('workspace')).toBe('team')
      expect(data.get('scope')).toBe('workspace')
      expect(screen.getByText('Server search result')).toBeInstanceOf(Element)
      expect(getWikiPage).not.toHaveBeenCalled()
      expect(navigateFeature).not.toHaveBeenCalled()
      view.rerender(
        <WikiPageClient
          initial={{
            ...initial,
            searchQuery: 'new',
            filterTags: 'docs',
            searchResults: [{ ...result, title: 'Refreshed server result' }],
          }}
        />,
      )
      expect(screen.getByText('Refreshed server result')).toBeInstanceOf(Element)
      expect(screen.queryByText('Server search result')).toBeNull()
    })

    test('uses one named ServerFn attachment file field and the shared backend File schema', async () => {
      expect.hasAssertions()
      const { container } = render(<WikiPageClient initial={seed('read')} />)
      fireEvent.click(screen.getByRole('button', { name: /Attach file/u }))
      const form = container.querySelector<HTMLInputElement>(
        'input[type="hidden"][name="entityId"][value="page"]',
      )?.form
      expect(form?.querySelector<HTMLInputElement>('input[name="workspaceSlug"]')?.value).toBe('team')
      expect(form?.querySelector<HTMLInputElement>('input[name="entityType"]')?.value).toBe('wiki_page')
      expect(form?.getAttribute('action')).not.toContain('/attachments/upload')
      expect(screen.getByText(/10 MiB including form data/u)).toBeInstanceOf(Element)
      expect(form?.querySelectorAll('input[type="file"][name="file"]')).toHaveLength(1)
      const input = form?.querySelector<HTMLInputElement>('input[type="file"]')
      expect(input).toBeInstanceOf(HTMLInputElement)
      const file = new File(['x'], 'large.png', { type: 'image/png' })
      Object.defineProperty(file, 'size', { value: 50 * 1024 * 1024 + 1 })
      if (!input) {
        throw new Error('Missing native attachment file input')
      }
      fireEvent.change(input, {
        target: { files: [new File(['valid'], 'valid.png', { type: 'image/png' })] },
      })
      expect(screen.getByRole('button', { name: 'Upload' }).hasAttribute('disabled')).toBe(false)
      fireEvent.change(input, { target: { files: [file] } })
      expect(screen.getByRole('button', { name: 'Upload' }).hasAttribute('disabled')).toBe(true)
      expect(isNonEmptyText(screen.getByRole('alert').textContent)).toBe(true)
      if (!form) {
        throw new Error('Missing native attachment form')
      }
      await act(async () => {
        expect(fireEvent.submit(form)).toBe(false)
      })
    })

    test('inserts inline image metadata through the named ServerFn without replacing the unsaved draft', async () => {
      expect.hasAssertions()
      vi.mocked(uploadInlineImage).mockResolvedValue({
        ok: true,
        value: { contentType: 'image/png', filename: 'inline.png', id: 'inline-file', size: 5 },
      })
      render(<WikiPageClient initial={seed()} />)
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Unsaved draft' } })
      fireEvent.click(screen.getByRole('button', { name: 'Paste inline image' }))
      await waitFor(() => {
        expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe(
          'Unsaved draft\n![inline](/api/files/inline-file?workspace=team)',
        )
      })
      const imageFile: unknown = expect.any(File)
      expect(uploadInlineImage).toHaveBeenCalledWith({
        workspaceSlug: 'team',
        entityType: 'wiki_page',
        entityId: 'page',
        file: imageFile,
      })
      expect(saveWikiPage).not.toHaveBeenCalled()
    })

    test('preserves the unsaved draft when an inline ServerFn upload is rejected by request limits', async () => {
      vi.mocked(uploadInlineImage).mockResolvedValue({
        message: "Request body exceeds Effront's limit.",
        ok: false,
        status: 413,
      })
      render(<WikiPageClient initial={seed()} />)
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Keep my draft' } })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Paste inline image' }))
      })
      expect(uploadInlineImage).toHaveBeenCalledOnce()
      expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('Keep my draft')
      expect(saveWikiPage).not.toHaveBeenCalled()
    })

    test('validates the TanStack draft before invoking a save and preserves the unsaved body', async () => {
      render(<WikiPageClient initial={seed()} />)
      fireEvent.change(screen.getByLabelText('Page title'), { target: { value: '' } })
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Keep my draft' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await expect(
        screen.findByText('Use a title between 1 and 300 characters and content at most 500000 characters.'),
      ).resolves.toBeInstanceOf(Element)
      expect(saveWikiPage).not.toHaveBeenCalled()
      expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('Keep my draft')
    })

    test('ignores a stale draft lookup after cancel and reopening the editor', async () => {
      const pending = Promise.withResolvers<Awaited<ReturnType<typeof getWikiDraftState>>>()
      vi.mocked(getWikiDraftState).mockReturnValueOnce(pending.promise)
      vi.mocked(getWikiDraftState).mockResolvedValueOnce({ ok: true, value: { draft: JSON_NULL, revision: JSON_NULL } })
      render(<WikiPageClient initial={seed('read')} />)
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
      await waitFor(() => {
        expect(getWikiDraftState).toHaveBeenCalledTimes(1)
      })
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
      await waitFor(() => {
        expect(getWikiDraftState).toHaveBeenCalledTimes(2)
      })
      await act(async () => {
        pending.resolve({ ok: true, value: { draft: seedRecoverableDraft().draft, revision: 'stale' } })
      })
      expect(screen.queryByText(/Restore unsaved draft/u)).toBeNull()
      expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('Published')
    })

    test('retains editor content and exposes original overwrite controls on a revision conflict', async () => {
      vi.mocked(saveWikiPage).mockResolvedValue({ message: 'Conflict', ok: false, status: 409 })
      render(<WikiPageClient initial={seed()} />)
      fireEvent.change(screen.getByLabelText('Markdown'), {
        target: { value: 'My conflicted body' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await expect(screen.findByRole('button', { name: 'Overwrite with mine' })).resolves.toBeInstanceOf(Element)
      expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('My conflicted body')
    })

    test('retries an explicit overwrite with the freshly read revision after a conflict', async () => {
      vi.mocked(saveWikiPage).mockResolvedValueOnce({ message: 'Conflict', ok: false, status: 409 })
      const initial = seed()
      vi.mocked(getWikiPage).mockResolvedValueOnce({
        ok: true,
        value: { ...initial.page, project_id: initial.page.project_id ?? JSON_NULL, revisionId: 'latest-revision' },
      })
      render(<WikiPageClient initial={initial} />)
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Retried text' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Overwrite with mine' }))
      await waitFor(() => {
        expect(saveWikiPage).toHaveBeenCalledTimes(2)
      })
      expect(saveWikiPage).toHaveBeenLastCalledWith(
        expect.objectContaining({ baseRevisionId: 'latest-revision', content: 'Retried text' }),
      )
    })

    test.each([
      ['missing', undefined],
      ['null', JSON_NULL],
      ['existing', 'rev'],
    ] as const)('preserves the %s revision intent when publishing', async (label, revisionId) => {
      const initial = seed()
      if (label === 'missing') {
        delete initial.page.revisionId
        initial.revisions = []
      } else {
        initial.page.revisionId = revisionId
      }
      render(<WikiPageClient initial={initial} />)
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Edited' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(saveWikiPage).toHaveBeenCalledOnce())
      const payload = vi.mocked(saveWikiPage).mock.calls[0][0]
      expect(Object.hasOwn(payload, 'baseRevisionId')).toBe(label !== 'missing')
      if (label !== 'missing') expect(payload.baseRevisionId).toBe(revisionId)
    })

    test.each([
      ['missing', undefined],
      ['null', JSON_NULL],
    ] as const)('uses an explicit no-revision condition when overwriting a %s revision', async (label, revisionId) => {
      vi.mocked(saveWikiPage).mockResolvedValueOnce({ message: 'Conflict', ok: false, status: 409 })
      const initial = seed()
      const current = { ...initial.page, project_id: initial.page.project_id ?? JSON_NULL, revisionId }
      if (label === 'missing') delete current.revisionId
      vi.mocked(getWikiPage).mockResolvedValueOnce({ ok: true, value: current })
      render(<WikiPageClient initial={initial} />)
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Retried' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Overwrite with mine' }))
      await waitFor(() => expect(saveWikiPage).toHaveBeenCalledTimes(2))
      expect(vi.mocked(saveWikiPage).mock.calls[1][0]).toMatchObject({ baseRevisionId: JSON_NULL })
    })

    test('protects unsaved native navigation while allowing same-URL framework refresh', () => {
      const navigation = new EventTarget()
      vi.stubGlobal('navigation', navigation)
      const confirm = vi.spyOn(globalThis, 'confirm').mockReturnValue(false)
      render(<WikiPageClient initial={seed()} />)
      fireEvent.change(screen.getByLabelText('Page title'), { target: { value: 'Unsaved' } })
      const refreshed = Object.assign(new Event('navigate', { cancelable: true }), {
        destination: { url: globalThis.location.href },
      })
      navigation.dispatchEvent(refreshed)
      expect(confirm).not.toHaveBeenCalled()
      const leaving = Object.assign(new Event('navigate', { cancelable: true }), {
        destination: { url: new URL('/wiki/other', globalThis.location.href).href },
      })
      navigation.dispatchEvent(leaving)
      expect(confirm).toHaveBeenCalledOnce()
      expect(leaving.defaultPrevented).toBe(true)
    })

    test('does not perform initial client data loads and preserves edited title across same-URL refreshed props', async () => {
      const initial = seed()
      const view = render(<WikiPageClient initial={initial} />)
      expect(saveWikiPage).not.toHaveBeenCalled()
      expect(getWikiPage).not.toHaveBeenCalled()
      expect(getWikiDraft).not.toHaveBeenCalled()
      fireEvent.change(screen.getByLabelText('Page title'), { target: { value: 'Unsaved title' } })
      view.rerender(
        <WikiPageClient
          initial={{
            ...initial,
            page: { ...initial.page, title: "Other person's title", revisionId: 'new-rev' },
          }}
        />,
      )
      expect(screen.getByLabelText<HTMLInputElement>('Page title').value).toBe('Unsaved title')
      view.unmount()
    })

    test('autosaves once and does not loop when mutation refresh adopts an equivalent page object', async () => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      })
      const initial = seed()
      const view = render(<WikiPageClient initial={initial} />)
      fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Unsaved body' } })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100)
      })
      expect(saveWikiDraft).toHaveBeenCalledOnce()
      expect(saveWikiDraft).toHaveBeenCalledWith({
        baseRevisionId: 'rev',
        content: 'Unsaved body',
        expectedDraftRevision: JSON_NULL,
        slug: 'guide',
        title: 'Guide',
        workspaceSlug: 'team',
      })
      view.rerender(<WikiPageClient initial={{ ...initial, page: { ...initial.page } }} />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000)
      })
      expect(saveWikiDraft).toHaveBeenCalledOnce()
      expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('Unsaved body')
    })
  })
})
