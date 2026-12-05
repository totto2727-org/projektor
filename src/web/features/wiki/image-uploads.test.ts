import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
// @vitest-environment jsdom
import { Iterable } from 'effect'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { imageUploads, insertUploadedImages } from './image-uploads.ts'

const views: EditorView[] = []
const editor = function editor(doc = 'before after'): EditorView {
  const view = new EditorView({ state: EditorState.create({ doc, extensions: [imageUploads] }) })
  views.push(view)
  return view
}
describe('deferred image uploads', () => {
  afterEach(() => {
    Iterable.forEach(views.splice(0), (view) => {
      view.destroy()
    })
  })

  test('maps the insertion point through concurrent edits and deletion', async () => {
    const view = editor()
    const upload = Promise.withResolvers<string | null>()
    const pending = insertUploadedImages(view, [new File(['x'], 'image.png')], 7, async () => upload.promise)
    view.dispatch({ changes: { from: 0, to: 7, insert: 'new ' } })
    upload.resolve('/image')
    await pending
    expect(view.state.doc.toString()).toBe('new ![image.png](/image)\nafter')
  })

  test('does not dispatch into a destroyed editor or start another upload', async () => {
    const view = editor()
    const upload = Promise.withResolvers<string | null>()
    const uploadFile = vi.fn<() => Promise<string | null>>().mockReturnValue(upload.promise)
    const pending = insertUploadedImages(view, [new File(['x'], 'a.png'), new File(['x'], 'b.png')], 7, uploadFile)
    view.destroy()
    upload.resolve('/image')
    await expect(pending).resolves.toBeUndefined()
    expect(uploadFile).toHaveBeenCalledOnce()
    expect(view.state.doc.toString()).toBe('before after')
    views.splice(views.indexOf(view), 1)
  })

  test('cancels pending insertions when the editor switches documents', async () => {
    const view = editor()
    const upload = Promise.withResolvers<string | null>()
    const pending = insertUploadedImages(view, [new File(['x'], 'a.png')], 7, async () => upload.promise)
    view.plugin(imageUploads)?.cancel()
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'another page' } })
    upload.resolve('/image')
    await pending
    expect(view.state.doc.toString()).toBe('another page')
  })

  test('handles failed uploads and inserts subsequent images in order', async () => {
    const view = editor('')
    const uploadFile = vi
      .fn<() => Promise<string>>()
      // oxlint-disable-next-line rules/require-tagged-error -- A rejected browser upload can carry a native Error; later files must still be inserted.
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue('/image')
    await insertUploadedImages(
      view,
      [new File(['x'], 'bad.png'), new File(['x'], '[a].png'), new File(['x'], 'b.png')],
      0,
      uploadFile,
    )
    expect(view.state.doc.toString()).toBe('![\\[a\\].png](/image)\n![b.png](/image)\n')
  })
})
