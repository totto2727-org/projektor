// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { MarkdownPreview } from './markdown-preview.tsx'
import { renderMarkdownDocument } from './render.ts'
import type { RenderedMarkdown } from './render.ts'

vi.mock(import('./render.ts'), () => ({ renderMarkdownDocument: vi.fn<typeof renderMarkdownDocument>() }))
const renderDocument = vi.mocked(renderMarkdownDocument)
const document = (text: string): RenderedMarkdown => ({ html: `<p>${text}</p>`, toc: [] })

describe('local Comark preview', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    renderDocument.mockReset()
  })

  test('renders prepared canonical HTML during SSR without client effects', () => {
    expect(
      renderToStaticMarkup(<MarkdownPreview content='**Server**' initial={document('<strong>Server</strong>')} />),
    ).toContain('<strong>Server</strong>')
    expect(renderDocument).not.toHaveBeenCalled()
  })

  test('adopts updated canonical action props synchronously without re-rendering Markdown', () => {
    const view = render(<MarkdownPreview content='old' initial={document('Before action')} />)
    view.rerender(<MarkdownPreview content='new' initial={document('After action')} />)
    expect(screen.getByText('After action')).toBeInstanceOf(Element)
    expect(screen.queryByText('Before action')).toBeNull()
    expect(renderDocument).not.toHaveBeenCalled()
  })

  test('debounces rapid edits and ignores superseded async completions', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    const previous = Promise.withResolvers<RenderedMarkdown>()
    renderDocument.mockReturnValueOnce(previous.promise).mockResolvedValueOnce(document('New preview'))
    const view = render(<MarkdownPreview content='old' />)
    await act(async () => vi.advanceTimersByTimeAsync(200))
    view.rerender(<MarkdownPreview content='intermediate' />)
    await act(async () => vi.advanceTimersByTimeAsync(100))
    view.rerender(<MarkdownPreview content='new' />)
    await act(async () => vi.advanceTimersByTimeAsync(200))
    expect(screen.getByText('New preview')).toBeInstanceOf(Element)
    await act(async () => {
      previous.resolve(document('Stale preview'))
      await Promise.resolve()
    })
    expect(screen.queryByText('Stale preview')).toBeNull()
    expect(renderDocument.mock.calls.map(([content]) => content)).toStrictEqual(['old', 'new'])
  })

  test('clears previous entity text during rerender and handles errors safely', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    // oxlint-disable-next-line rules/require-tagged-error -- The renderer can reject with a native Error containing private diagnostics that must stay out of the DOM.
    renderDocument.mockRejectedValue(new Error('private diagnostic'))
    const view = render(<MarkdownPreview content='old' initial={document('Old entity')} />)
    view.rerender(<MarkdownPreview content='next' />)
    expect(screen.queryByText('Old entity')).toBeNull()
    await act(async () => vi.advanceTimersByTimeAsync(200))
    expect(screen.getByText('Unable to render Markdown.')).toBeInstanceOf(Element)
    expect(screen.queryByText('private diagnostic')).toBeNull()
  })
})
