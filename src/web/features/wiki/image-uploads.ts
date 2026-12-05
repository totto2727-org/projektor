import { ViewPlugin } from '@codemirror/view'
import type { EditorView, ViewUpdate } from '@codemirror/view'
import { String, Predicate, Iterable, Effect } from 'effect'

// Text typed at the upload anchor stays before the eventual image.
const AFTER_INSERTED_TEXT = 1

interface UploadAnchor {
  position: number
}

class ImageUploads {
  public anchors = new Set<UploadAnchor>()

  public update(update: ViewUpdate): void {
    if (!update.docChanged) {
      return
    }
    Iterable.forEach(this.anchors, (anchor) => {
      anchor.position = update.changes.mapPos(anchor.position, AFTER_INSERTED_TEXT)
    })
  }

  public cancel(): void {
    this.anchors.clear()
  }

  public destroy(): void {
    this.cancel()
  }
}

type ImageUploadPlugin = Omit<ImageUploads, 'anchors'> & Readonly<Pick<ImageUploads, 'anchors'>>

export const imageUploads = ViewPlugin.fromClass<ImageUploadPlugin>(ImageUploads)

const uploadedImageUrl = async function uploadedImageUrl(
  file: File,
  upload: (file: File) => Promise<string | null | undefined>,
): Promise<string | null | undefined> {
  try {
    return await upload(file)
  } catch {
    return undefined
  }
}

// oxlint-disable-next-line eslint/max-params -- The editor view, files, insertion position and upload operation are distinct inputs.
export const insertUploadedImages = async function insertUploadedImages(
  view: EditorView,
  files: Readonly<File[]>,
  position: number,
  upload: (file: File) => Promise<string | null | undefined>,
): Promise<void> {
  const uploads = view.plugin(imageUploads)
  if (!uploads) {
    return
  }
  const anchor: UploadAnchor = { position }
  uploads.anchors.add(anchor)
  try {
    const pending = Iterable.takeWhile(files, () => uploads.anchors.has(anchor))
    const insert = (file: File): Effect.Effect<void> =>
      Effect.promise(async () => {
        const url = await uploadedImageUrl(file, upload)
        if (!uploads.anchors.has(anchor)) {
          return
        }
        if (Predicate.isNotNullish(url) && String.isNonEmpty(url)) {
          const label = file.name.replaceAll(/[\\[\]]/gu, globalThis.String.raw`\$&`)
          view.dispatch({ changes: { from: anchor.position, insert: `![${label}](${url})\n` } })
        }
      })
    // oxlint-disable-next-line rules/no-effect-runtime-run -- Each paste or drop owns one ordered upload sequence and stops starting uploads when its editor anchor is removed.
    await Effect.runPromise(Effect.forEach(pending, insert, { discard: true }))
  } finally {
    uploads.anchors.delete(anchor)
  }
}
