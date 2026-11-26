import { ViewPlugin } from '@codemirror/view'
import type { EditorView, ViewUpdate } from '@codemirror/view'
import { String, Predicate, Iterable } from 'effect'

interface UploadAnchor {
  position: number
  active: boolean
}

class ImageUploads {
  public anchors = new Set<UploadAnchor>()

  public update(update: ViewUpdate): void {
    if (!update.docChanged) {
      return
    }
    Iterable.forEach(this.anchors, (anchor) => {
      anchor.position = update.changes.mapPos(anchor.position, 1)
    })
  }

  public cancel(): void {
    Iterable.forEach(this.anchors, (anchor) => {
      anchor.active = false
    })
    this.anchors.clear()
  }

  public destroy(): void {
    this.cancel()
  }
}

type ImageUploadPlugin = Omit<ImageUploads, 'anchors'> & Readonly<Pick<ImageUploads, 'anchors'>>

export const imageUploads = ViewPlugin.fromClass<ImageUploadPlugin>(ImageUploads)

export const insertUploadedImages = async function insertUploadedImages(
  view: EditorView,
  files: Readonly<File[]>,
  position: number,
  upload: (file: File) => Promise<string | null>,
): Promise<void> {
  const uploads = view.plugin(imageUploads)
  if (!uploads) {
    return
  }
  const anchor: UploadAnchor = { position, active: true }
  uploads.anchors.add(anchor)
  try {
    for (const file of files) {
      if (!anchor.active) {
        return
      }
      let url: string | null | undefined
      try {
        url = await upload(file)
        if (!anchor.active) {
          return
        }
      } catch {
        url = undefined
      }
      if (Predicate.isNotNullish(url) && String.isNonEmpty(url)) {
        const label = file.name.replaceAll(/[\\[\]]/gu, globalThis.String.raw`\$&`)
        view.dispatch({ changes: { from: anchor.position, insert: `![${label}](${url})\n` } })
      }
    }
  } finally {
    uploads.anchors.delete(anchor)
  }
}
