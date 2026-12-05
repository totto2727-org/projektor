// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { assert, describe, afterEach, expect, test, vi } from 'vite-plus/test'

import { MarkdownEditor } from './markdown-editor.tsx'

vi.mock(import('@/components/markdown/use-markdown-preview.ts'), () => ({
  useMarkdownPreview: () => ({ html: '', toc: [] }),
}))

const selectDraftEnd = function selectDraftEnd(): { textbox: HTMLElement; view: EditorView } {
  const textbox = screen.getByRole('textbox', { name: 'Markdown editor' })
  const view = EditorView.findFromDOM(textbox)
  assert(view, 'Expected the real CodeMirror view')
  act(() => {
    view.dispatch({ selection: { anchor: 5 } })
  })
  return { textbox, view }
}

describe('covers Wiki Markdown editor', () => {
  afterEach(cleanup)

  test('retains the editor and selection while using the latest committed change and image callbacks', async () => {
    expect.hasAssertions()
    const originalChange = vi.fn<(value: string) => void>()
    const currentChange = vi.fn<(value: string) => void>()
    const originalUpload = vi.fn<() => Promise<string>>().mockResolvedValue('/old.png')
    const upload = Promise.withResolvers<string | null>()
    const currentUpload = vi.fn<(file: File) => Promise<string | null>>().mockReturnValue(upload.promise)
    const { rerender } = render(<MarkdownEditor value='Draft' onChange={originalChange} onImageFile={originalUpload} />)
    const { textbox, view } = selectDraftEnd()

    rerender(<MarkdownEditor value='Draft' onChange={currentChange} onImageFile={currentUpload} />)
    expect({
      sameTextbox: screen.getByRole('textbox', { name: 'Markdown editor' }) === textbox,
      sameView: EditorView.findFromDOM(textbox) === view,
      selection: view.state.selection.main.from,
    }).toStrictEqual({ sameTextbox: true, sameView: true, selection: 5 })
    act(() => {
      view.dispatch({ changes: { from: 5, insert: ' newest' } })
    })
    expect({ latest: currentChange.mock.lastCall, original: originalChange.mock.calls }).toStrictEqual({
      latest: ['Draft newest'],
      original: [],
    })

    const file = new File(['image'], 'latest.png', { type: 'image/png' })
    fireEvent.paste(textbox, {
      clipboardData: { items: [{ kind: 'file', type: file.type, getAsFile: () => file }] },
    })
    expect({ current: currentUpload.mock.calls, original: originalUpload.mock.calls }).toStrictEqual({
      current: [[file]],
      original: [],
    })
    act(() => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: ' while uploading' } })
    })
    await act(async () => {
      upload.resolve('/latest.png')
      await upload.promise
    })
    await waitFor(() => {
      expect(view.state.doc.toString()).toContain('![latest.png](/latest.png)')
      expect(view.state.doc.toString()).toContain('while uploading')
    })
    expect(currentChange).toHaveBeenLastCalledWith(view.state.doc.toString())
  })
})
