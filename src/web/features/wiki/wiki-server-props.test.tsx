// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Function, Predicate } from 'effect'
import { afterEach, describe, expect, test, vi, assert } from 'vite-plus/test'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { uploadInlineImage } from '@/attachment-actions.ts'

import { saveWikiPage, saveWikiDraft, getWikiPage, getWikiDraftState, getWikiDraft } from './actions.ts'
import { navigateFeature } from './navigation.ts'
import { seed, seedRecoverableDraft, searchResult, flushWikiEvent } from './wiki-client-test-fixture.ts'
import { WikiPageClient } from './wiki-page-client.tsx'
import type { WikiSeed } from './wiki-page-model.ts'

// Register the shared ServerFn doubles before Vitest imports their React consumers.
const { resetWikiClient } = await vi.hoisted(async () => import('./wiki-client-mocks.ts'))

const findStyle = (media: CSSMediaRule, selector: string): CSSStyleRule | undefined =>
  [...media.cssRules].filter((rule) => rule instanceof CSSStyleRule).find((rule) => rule.selectorText === selector)

const mobileWikiRules = (stylesheet: CSSStyleSheet): CSSMediaRule | undefined =>
  [...stylesheet.cssRules]
    .filter((rule) => rule instanceof CSSMediaRule)
    .find(
      (rule) => rule.conditionText === '(max-width: 640px)' && Predicate.isNotNullish(findStyle(rule, '.wiki-sidebar')),
    )

const pageView = (initial: WikiSeed): React.JSX.Element => <WikiPageClient initial={initial} />

describe('wiki server prop adoption', () => {
  afterEach(resetWikiClient)

  test('keeps the mobile page-tree backdrop aligned below the header and below the drawer', () => {
    const { container } = render(<WikiPageClient initial={seed()} />)
    const stylesheet = container.querySelector('style')?.sheet
    assert.exists(stylesheet)
    const mobile = mobileWikiRules(stylesheet)
    assert.exists(mobile)
    const sidebar = findStyle(mobile, '.wiki-sidebar')
    const backdrop = findStyle(mobile, '.wiki-drawer-overlay')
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
    expect({
      expanded: trigger.getAttribute('aria-expanded'),
      focused: sidebar.contains(document.activeElement),
      open: backdrop.classList.contains('wiki-drawer-overlay-open'),
    }).toStrictEqual({ expanded: 'true', focused: true, open: true })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect({
      expanded: trigger.getAttribute('aria-expanded'),
      focused: document.activeElement === trigger,
    }).toStrictEqual({ expanded: 'false', focused: true })
    fireEvent.click(trigger)
    fireEvent.click(backdrop)
    expect({
      expanded: trigger.getAttribute('aria-expanded'),
      open: backdrop.classList.contains('wiki-drawer-overlay-open'),
      focused: document.activeElement === trigger,
    }).toStrictEqual({ expanded: 'false', open: false, focused: true })
  })
})

describe('wiki search and filters', () => {
  afterEach(resetWikiClient)

  test('submits search and filters through native GET and renders refreshed server result arrays directly', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    const result = searchResult()
    const initial = seed('read')
    initial.searchQuery = 'old'
    initial.searchResults = [result]
    const view = render(<WikiPageClient initial={initial} />)
    fireEvent.change(screen.getByLabelText('Search wiki pages'), { target: { value: 'new' } })
    fireEvent.change(screen.getByLabelText('Filter wiki pages by tags'), {
      target: { value: 'docs' },
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    const form = view.container.querySelector<HTMLFormElement>('form[method="get"]')
    assert.exists(form, 'Missing native Wiki search form')
    const data = new FormData(form)
    expect({
      action: form.getAttribute('action'),
      q: data.get('q'),
      tags: data.get('tags'),
      workspace: data.get('workspace'),
      scope: data.get('scope'),
    }).toStrictEqual({ action: '/wiki/guide', q: 'new', tags: 'docs', workspace: 'team', scope: 'workspace' })
    expect(screen.getByText('Server search result')).toBeInstanceOf(Element)
    expect({
      reads: vi.mocked(getWikiPage).mock.calls.length,
      navigations: vi.mocked(navigateFeature).mock.calls.length,
    }).toStrictEqual({ reads: 0, navigations: 0 })
    view.rerender(
      pageView({
        ...initial,
        searchQuery: 'new',
        filterTags: 'docs',
        searchResults: [{ ...result, title: 'Refreshed server result' }],
      }),
    )
    expect(screen.getByText('Refreshed server result')).toBeInstanceOf(Element)
    expect(screen.queryByText('Server search result')).toBeNull()
  })
})

describe('wiki editor uploads', () => {
  afterEach(resetWikiClient)

  test('uses one named ServerFn attachment file field and the shared backend File schema', async () => {
    expect.hasAssertions()
    const { container } = render(<WikiPageClient initial={seed('read')} />)
    fireEvent.click(screen.getByRole('button', { name: /Attach file/u }))
    const form = container.querySelector<HTMLInputElement>('input[type="hidden"][name="entityId"][value="page"]')?.form
    assert.exists(form, 'Missing native attachment form')
    const input = form.querySelector<HTMLInputElement>('input[type="file"]')
    assert.instanceOf(input, HTMLInputElement)
    expect({
      workspace: form.querySelector<HTMLInputElement>('input[name="workspaceSlug"]')?.value,
      entity: form.querySelector<HTMLInputElement>('input[name="entityType"]')?.value,
      namedFiles: form.querySelectorAll('input[type="file"][name="file"]').length,
      legacyAction: form.getAttribute('action')?.includes('/attachments/upload') === true,
      hasSizeLimit: screen.getByText(/10 MiB including form data/u) instanceof Element,
    }).toStrictEqual({ workspace: 'team', entity: 'wiki_page', namedFiles: 1, legacyAction: false, hasSizeLimit: true })
    const file = new File(['x'], 'large.png', { type: 'image/png' })
    Object.defineProperty(file, 'size', { value: 50 * 1024 * 1024 + 1 })
    fireEvent.change(input, {
      target: { files: [new File(['valid'], 'valid.png', { type: 'image/png' })] },
    })
    expect(screen.getByRole('button', { name: 'Upload' }).hasAttribute('disabled')).toBe(false)
    fireEvent.change(input, { target: { files: [file] } })
    expect(screen.getByRole('button', { name: 'Upload' }).hasAttribute('disabled')).toBe(true)
    expect(isNonEmptyText(screen.getByRole('alert').textContent)).toBe(true)
    await flushWikiEvent(() => {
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
    await flushWikiEvent(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Paste inline image' }))
    })
    expect(uploadInlineImage).toHaveBeenCalledOnce()
    expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('Keep my draft')
    expect(saveWikiPage).not.toHaveBeenCalled()
  })
})

describe('editor drafts and conflicts', () => {
  afterEach(resetWikiClient)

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
    expect.hasAssertions()
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof getWikiDraftState>>>()
    vi.mocked(getWikiDraftState).mockReturnValueOnce(pending.promise)
    // oxlint-disable-next-line unicorn/no-null -- The successful lookup returns explicit null for both absent draft and revision.
    vi.mocked(getWikiDraftState).mockResolvedValueOnce({ ok: true, value: { draft: null, revision: null } })
    render(<WikiPageClient initial={seed('read')} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await waitFor(() => {
      expect(getWikiDraftState).toHaveBeenCalledOnce()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await waitFor(() => {
      expect(getWikiDraftState).toHaveBeenCalledTimes(2)
    })
    await flushWikiEvent(() => {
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
    expect.hasAssertions()
    vi.mocked(saveWikiPage).mockResolvedValueOnce({ message: 'Conflict', ok: false, status: 409 })
    const initial = seed()
    vi.mocked(getWikiPage).mockResolvedValueOnce({
      ok: true,
      value: { ...initial.page, revisionId: 'latest-revision' },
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
})

describe('wiki revision intent', () => {
  afterEach(resetWikiClient)

  test.each([
    ['missing', {}],
    // oxlint-disable-next-line unicorn/no-null -- The explicit no-revision case must remain distinct from an omitted revision key.
    ['null', { revisionId: null }],
    ['existing', { revisionId: 'rev' }],
  ] as const)('preserves the %s revision intent when publishing', async (label, revision) => {
    expect.hasAssertions()
    const initial = seed()
    delete initial.page.revisionId
    Object.assign(initial.page, revision)
    render(<WikiPageClient initial={initial} />)
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Edited' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(saveWikiPage).toHaveBeenCalledOnce()
    })
    const [[payload]] = vi.mocked(saveWikiPage).mock.calls
    expect(Object.hasOwn(payload, 'baseRevisionId')).toBe(label !== 'missing')
    expect(payload.baseRevisionId).toBe(Reflect.get(revision, 'revisionId'))
  })

  test.each([
    ['missing', {}],
    // oxlint-disable-next-line unicorn/no-null -- The explicit no-revision case must remain distinct from an omitted revision key.
    ['null', { revisionId: null }],
  ] as const)('uses an explicit no-revision condition when overwriting a %s revision', async (_label, revision) => {
    expect.hasAssertions()
    vi.mocked(saveWikiPage).mockResolvedValueOnce({ message: 'Conflict', ok: false, status: 409 })
    const initial = seed()
    const current = { ...initial.page }
    delete current.revisionId
    Object.assign(current, revision)
    vi.mocked(getWikiPage).mockResolvedValueOnce({ ok: true, value: current })
    render(<WikiPageClient initial={initial} />)
    fireEvent.change(screen.getByLabelText('Markdown'), { target: { value: 'Retried' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Overwrite with mine' }))
    await waitFor(() => {
      expect(saveWikiPage).toHaveBeenCalledTimes(2)
    })
    // oxlint-disable-next-line unicorn/no-null -- Overwriting an unversioned page requires an explicit no-revision precondition.
    expect(vi.mocked(saveWikiPage).mock.calls[1][0]).toMatchObject({ baseRevisionId: null })
  })
})

describe('wiki same-URL navigation and refresh', () => {
  afterEach(resetWikiClient)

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

  test('does not perform initial client data loads and preserves edited title across same-URL refreshed props', () => {
    const initial = seed()
    const view = render(<WikiPageClient initial={initial} />)
    expect(saveWikiPage).not.toHaveBeenCalled()
    expect(getWikiPage).not.toHaveBeenCalled()
    expect(getWikiDraft).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Page title'), { target: { value: 'Unsaved title' } })
    view.rerender(
      pageView({
        ...initial,
        page: { ...initial.page, title: "Other person's title", revisionId: 'new-rev' },
      }),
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
      // oxlint-disable-next-line unicorn/no-null -- A draft mutation must send an explicit no-head precondition.
      expectedDraftRevision: null,
      slug: 'guide',
      title: 'Guide',
      workspaceSlug: 'team',
    })
    view.rerender(pageView({ ...initial, page: { ...initial.page } }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    expect(saveWikiDraft).toHaveBeenCalledOnce()
    expect(screen.getByLabelText<HTMLTextAreaElement>('Markdown').value).toBe('Unsaved body')
  })
})
