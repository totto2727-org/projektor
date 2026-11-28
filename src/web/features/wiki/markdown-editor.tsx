'use client'

import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import type { ViewUpdate } from '@codemirror/view'
import { Array, Iterable, Number, Predicate } from 'effect'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { JSX } from 'react'

import { useMarkdownPreview } from '@/components/markdown/use-markdown-preview.ts'

import { imageUploads, insertUploadedImages } from './image-uploads.ts'

const KEYBOARD_CLICK_DETAIL = 0
const HEADING_ONE = 1
const HEADING_TWO = 2
const HEADING_THREE = 3
type HeadingLevel = typeof HEADING_ONE | typeof HEADING_TWO | typeof HEADING_THREE

const LINK_LABEL_OPEN = '['
const LINK_LABEL_PLACEHOLDER = 'link text'
const LINK_TEMPLATE = `${LINK_LABEL_OPEN}${LINK_LABEL_PLACEHOLDER}](url)`
const LINK_LABEL_END_OFFSET = LINK_LABEL_OPEN.length + LINK_LABEL_PLACEHOLDER.length

export interface Props {
  value: string
  onChange: (value: string) => void
  minHeight?: string
  /*
   * PROJ-494: paste/drag-drop an image into the editor. Returning the URL to embed
   * inserts `![filename](url)` at the cursor/drop position; returning null (upload
   * failed, or the caller has no entity to attach to yet, e.g. the create-page form)
   * leaves the editor untouched. Undefined disables image interception entirely —
   * paste/drop of non-image content is never affected either way.
   */
  onImageFile?: (file: File) => Promise<string | null>
  /** ID of the visible caption for the editable surface. */
  ariaLabelledBy?: string
  ariaLabel?: string
}

/*
 * Mirrors services/files.ts's INLINE_TYPES on the API side — the set of image types the
 * API will actually serve inline (SVG is excluded there for script-execution risk, so
 * pasting one falls through to a manual "Attach file" upload instead of auto-embedding).
 */
export const PASTE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

const imageFilesFromClipboard = function imageFilesFromClipboard(data: DataTransfer | null): File[] {
  if (!data) {
    return []
  }
  const files: File[] = []
  Iterable.forEach(globalThis.Array.from(data.items), (item) => {
    if (item.kind === 'file' && PASTE_IMAGE_TYPES.has(item.type)) {
      const file = item.getAsFile()
      if (file) {
        files.push(file)
      }
    }
  })
  return files
}

const imageFilesFromDrop = function imageFilesFromDrop(data: DataTransfer | null): File[] {
  if (!data) {
    return []
  }
  return globalThis.Array.from(data.files).filter((file) => PASTE_IMAGE_TYPES.has(file.type))
}

/*
 * Sub-640px gets a 44px-square touch target (the toolbar was ~24px tall, well under
 * the accessible minimum on a phone). Desktop keeps the original compact sizing.
 */
const TOOLBAR_BUTTON_CLASS =
  'min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 inline-flex items-center justify-center ' +
  'px-[7px] py-[2px] border border-transparent rounded-[3px] bg-transparent text-text-base ' +
  'cursor-pointer text-[0.8rem] font-[inherit] leading-[1.5] hover:bg-border'

const mobileToggleClass = function mobileToggleClass(active: boolean): string {
  const base = 'min-h-[44px] px-[14px] py-[2px] border rounded-[3px] text-[0.8rem] font-[inherit] cursor-pointer'
  const state = active ? ' bg-accent text-white border-accent' : ' border-border bg-transparent text-text-base'
  return base + state
}

const wrapSelection = function wrapSelection(view: EditorView, before: string, after: string): boolean {
  const tr = view.state.changeByRange((range) => {
    const selected = view.state.sliceDoc(range.from, range.to)
    return {
      changes: { from: range.from, to: range.to, insert: before + selected + after },
      range: EditorSelection.range(range.from + before.length, range.from + before.length + selected.length),
    }
  })
  view.dispatch(tr)
  view.focus()
  return true
}

const prefixLines = function prefixLines(view: EditorView, prefix: string): boolean {
  const { state } = view
  const tr = state.changeByRange((range) => {
    const fromLine = state.doc.lineAt(range.from)
    const toLine = state.doc.lineAt(range.to)
    const lineCount = Number.increment(toLine.number - fromLine.number)
    const changes = globalThis.Array.from({ length: lineCount }, (_value, index) => ({
      from: state.doc.line(fromLine.number + index).from,
      insert: prefix,
    }))
    return {
      changes,
      range: EditorSelection.range(range.from + prefix.length, range.to + lineCount * prefix.length),
    }
  })
  view.dispatch(tr)
  view.focus()
  return true
}

/*
 * PROJ-566: a <label> with no `for` forwards clicks on its non-interactive descendants
 * to its first labelable control. When the editor is mounted inside such a label, that
 * control is this toolbar's first button — so every tap in the editor body (a plain
 * contenteditable div, not interactive content) silently ran Bold, wrapping whatever was
 * typed next in `**`. The forwarded event carries the pointer coordinates of the original
 * click, which land outside the button's own box; a genuine click on the button never
 * does. Keyboard activation reports detail 0 (and 0,0 coords) and must still pass.
 */
type PointerActivationEvent = Readonly<{
  clientX: number
  clientY: number
  currentTarget: Element | null
  detail: number
}>

const isDirectPointerActivation = function isDirectPointerActivation(event: PointerActivationEvent): boolean {
  if (event.detail === KEYBOARD_CLICK_DETAIL) {
    return true
  }
  const target = event.currentTarget
  if (!target) {
    return false
  }
  const bounds = target.getBoundingClientRect()
  return (
    event.clientX >= bounds.left &&
    event.clientX <= bounds.right &&
    event.clientY >= bounds.top &&
    event.clientY <= bounds.bottom
  )
}

const direct = function direct<Args extends unknown[]>(
  run: (...args: Args) => void,
  ...args: Args
): (selectedEvent: React.MouseEvent) => void {
  return (selectedEvent) => {
    if (isDirectPointerActivation(selectedEvent)) {
      run(...args)
    }
  }
}

interface MarkdownCommands {
  bold: () => void
  italic: () => void
  heading: (level: HeadingLevel) => void
  link: () => void
  codeBlock: () => void
  bulletList: () => void
  numberedList: () => void
}

const renderHeadingButton = function renderHeadingButton(
  onHeading: MarkdownCommands['heading'],
  level: HeadingLevel,
): JSX.Element {
  return (
    <button
      type='button'
      className={TOOLBAR_BUTTON_CLASS}
      onClick={direct(onHeading, level)}
      title={`Heading ${level}`}
    >
      {`H${level}`}
    </button>
  )
}

const EditorToolbar = ({ commands }: { commands: MarkdownCommands }): JSX.Element => (
  <div className='flex gap-[2px] px-[6px] py-1 bg-surface border-b border-border flex-wrap items-center'>
    <button type='button' className={TOOLBAR_BUTTON_CLASS} onClick={direct(commands.bold)} title='Bold (Ctrl+B)'>
      <strong>B</strong>
    </button>
    <button
      type='button'
      className={`${TOOLBAR_BUTTON_CLASS} italic`}
      onClick={direct(commands.italic)}
      title='Italic (Ctrl+I)'
    >
      I
    </button>
    <div className='w-px bg-border mx-[3px] my-[2px] self-stretch min-h-[16px]' />
    {renderHeadingButton(commands.heading, HEADING_ONE)}
    {renderHeadingButton(commands.heading, HEADING_TWO)}
    {renderHeadingButton(commands.heading, HEADING_THREE)}
    <div className='w-px bg-border mx-[3px] my-[2px] self-stretch min-h-[16px]' />
    <button type='button' className={TOOLBAR_BUTTON_CLASS} onClick={direct(commands.link)} title='Link'>
      Link
    </button>
    <button type='button' className={TOOLBAR_BUTTON_CLASS} onClick={direct(commands.codeBlock)} title='Code block'>
      Code
    </button>
    <button type='button' className={TOOLBAR_BUTTON_CLASS} onClick={direct(commands.bulletList)} title='Bullet list'>
      • List
    </button>
    <button
      type='button'
      className={TOOLBAR_BUTTON_CLASS}
      onClick={direct(commands.numberedList)}
      title='Numbered list'
    >
      1. List
    </button>
  </div>
)

const PreviewPane = ({ preview, mobilePreview }: { preview: string; mobilePreview: boolean }): JSX.Element => (
  <div
    className={
      mobilePreview
        ? 'flex-1 flex flex-col min-w-0'
        : 'flex-1 flex flex-col border-l border-border min-w-0 max-sm:hidden'
    }
  >
    <div
      className={
        'px-2 py-[2px] text-[0.7rem] text-text-muted bg-surface border-b border-border ' +
        'shrink-0 uppercase tracking-[0.06em]'
      }
    >
      Preview
    </div>
    {preview ? (
      <div
        className='markdown-content flex-1 overflow-auto px-4 py-3 text-sm leading-[1.7] text-text-base prose prose-sm max-w-none'
        // oxlint-disable-next-line react/no-danger -- The editor preview displays sanitized Comark output from useMarkdownPreview.
        dangerouslySetInnerHTML={{ __html: preview }}
      />
    ) : (
      <div className='flex-1 overflow-auto px-4 py-3 text-sm leading-[1.7] text-text-muted italic'>
        Nothing to preview.
      </div>
    )}
  </div>
)

const createMarkdownEditorState = function createMarkdownEditorState(
  config: { value: string; minHeight: string; contentAttributes: Record<string, string> },
  onUpdate: (update: ViewUpdate) => void,
  getImageHandler: () => Props['onImageFile'],
): EditorState {
  const customKeymap = [
    { key: 'Mod-b', run: (editor: EditorView) => wrapSelection(editor, '**', '**') },
    { key: 'Mod-i', run: (editor: EditorView) => wrapSelection(editor, '_', '_') },
  ]

  return EditorState.create({
    doc: config.value,
    extensions: [
      history(),
      imageUploads,
      markdown(),
      keymap.of([...customKeymap, ...historyKeymap, ...defaultKeymap]),
      EditorView.updateListener.of(onUpdate),
      EditorView.theme({
        '&': { background: 'var(--bg)', color: 'var(--text)' },
        '.cm-content': {
          fontFamily: "ui-monospace, 'Cascadia Code', Menlo, Monaco, 'Courier New', monospace",
          /*
           * 16px on phones. Below 16px, iOS Safari zooms the viewport when a
           * field takes focus, and the viewport meta sets no maximum-scale —
           * so tapping into the editor used to jump the whole page.
           */
          fontSize: '1rem',
          padding: '0.5rem 0.75rem',
          minHeight: config.minHeight,
          caretColor: 'var(--text)',
        },
        '@media (min-width: 640px)': {
          '.cm-content': { fontSize: '0.875rem' },
        },
        '.cm-line': { lineHeight: '1.6' },
        '.cm-focused': { outline: 'none' },
        '.cm-cursor': { borderLeftColor: 'var(--text)' },
      }),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({
        ...config.contentAttributes,
        role: 'textbox',
        'aria-multiline': 'true',
      }),
      EditorView.domEventHandlers({
        paste(event, view) {
          const handler = getImageHandler()
          const files = imageFilesFromClipboard(event.clipboardData)
          if (!handler || Array.isArrayEmpty(files)) {
            return false
          }
          event.preventDefault()
          void insertUploadedImages(view, files, view.state.selection.main.from, handler)
          return true
        },
        drop(event, view) {
          const handler = getImageHandler()
          const files = imageFilesFromDrop(event.dataTransfer)
          if (!handler || Array.isArrayEmpty(files)) {
            return false
          }
          event.preventDefault()
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.from
          void insertUploadedImages(view, files, pos, handler)
          return true
        },
      }),
    ],
  })
}

const useMarkdownEditorCallbacks = function useMarkdownEditorCallbacks(
  onChange: Props['onChange'],
  onImageFile: Props['onImageFile'],
): { onChangeRef: React.RefObject<Props['onChange']>; onImageFileRef: React.RefObject<Props['onImageFile']> } {
  /*
   * The domEventHandlers extension below is installed once, in the mount effect — read
   * through a ref (updated at commit, not just on mount) so it always calls whichever
   * onImageFile the latest render passed, rather than closing over the first one forever.
   */
  const onImageFileRef = useRef(onImageFile)
  const onChangeRef = useRef(onChange)
  useLayoutEffect(() => {
    onImageFileRef.current = onImageFile
    onChangeRef.current = onChange
  }, [onImageFile, onChange])
  return { onChangeRef, onImageFileRef }
}

const useMarkdownEditorView = function useMarkdownEditorView(
  { value, onChange, onImageFile, ariaLabelledBy, ariaLabel = 'Markdown editor' }: Props,
  minHeight: string,
): { containerRef: React.RefObject<HTMLDivElement | null>; viewRef: React.RefObject<EditorView | undefined> } {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView>(undefined)
  const { onChangeRef, onImageFileRef } = useMarkdownEditorCallbacks(onChange, onImageFile)
  /*
   * The last doc content WE emitted via onChange. The "sync externally-driven value"
   * effect below compares the incoming `value` prop against this — not against the
   * live doc — so a same-tick echo of our own change (however delayed by Preact's
   * scheduling) is recognized as our own and skipped, instead of being re-dispatched
   * as if it were an external change and potentially clobbering keystrokes typed since
   * (PROJ-305: this race was making the editor appear to freeze mid-typing).
   */
  const lastEmitted = useRef(value)
  /*
   * True while the sync effect below is applying an external `value` change via
   * view.dispatch(). CM's own dispatch->updateListener call is synchronous, so
   * without this flag that dispatch re-enters onChange, which re-renders, whose
   * effect dispatches again — a synchronous ping-pong that locks the tab on every
   * keystroke (PROJ-312; the lastEmitted equality check alone doesn't catch this
   * because the echoed update can race ahead of it).
   */
  const applyingExternal = useRef(false)
  const contentAttributes: Record<string, string> = Predicate.isNullish(ariaLabelledBy)
    ? { 'aria-label': ariaLabel }
    : { 'aria-labelledby': ariaLabelledBy }
  const initialConfigRef = useRef({ value, minHeight, contentAttributes })

  useEffect((): (() => void) | undefined => {
    /*
     * PROJ-506: this effect is scheduled via Preact's rAF-batched effect flush, so it
     * can still run after the environment it was scheduled in has gone away — e.g. a
     * test's jsdom `document` torn down between when this mount effect was queued and
     * when it fires. `new EditorView` internally touches `document`, so guard both
     * halves of that race rather than just the DOM node.
     */
    if (!containerRef.current || Predicate.isNullish(globalThis.document)) {
      return undefined
    }

    const state = createMarkdownEditorState(
      initialConfigRef.current,
      (update) => {
        if (update.docChanged && !applyingExternal.current) {
          const next = update.state.doc.toString()
          lastEmitted.current = next
          onChangeRef.current(next)
        }
      },
      () => onImageFileRef.current,
    )

    const view = new EditorView({ state, parent: containerRef.current })
    viewRef.current = view

    return () => {
      view.destroy()
      viewRef.current = undefined
    }
  }, [onChangeRef, onImageFileRef])

  /*
   * Sync externally-driven value changes (e.g. switching issues). If `value` matches
   * what we last emitted, this render is just our own change echoing back through
   * props — nothing to do, regardless of whether the doc has since moved on further.
   */
  useEffect(() => {
    if (value === lastEmitted.current) {
      return
    }
    lastEmitted.current = value
    const view = viewRef.current
    if (!view) {
      return
    }
    const current = view.state.doc.toString()
    if (current === value) {
      return
    }
    view.plugin(imageUploads)?.cancel()
    applyingExternal.current = true
    try {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      })
    } catch (error) {
      applyingExternal.current = false
      throw error
    }
    applyingExternal.current = false
  }, [value])

  return { containerRef, viewRef }
}

const useMarkdownCommands = function useMarkdownCommands(
  viewRef: Readonly<{ current: EditorView | undefined }>,
): MarkdownCommands {
  const bold = function bold(): void {
    if (viewRef.current) {
      wrapSelection(viewRef.current, '**', '**')
    }
  }
  const italic = function italic(): void {
    if (viewRef.current) {
      wrapSelection(viewRef.current, '_', '_')
    }
  }
  const heading = function heading(level: HeadingLevel): void {
    if (viewRef.current) {
      prefixLines(viewRef.current, `${'#'.repeat(level)} `)
    }
  }
  const link = function link(): void {
    const view = viewRef.current
    if (!view) {
      return
    }
    const sel = view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)
    if (sel) {
      wrapSelection(view, LINK_LABEL_OPEN, '](url)')
    } else {
      // No selection — insert template and select the placeholder so user can type immediately
      const pos = view.state.selection.main.from
      view.dispatch({
        changes: { from: pos, insert: LINK_TEMPLATE },
        selection: EditorSelection.range(pos + LINK_LABEL_OPEN.length, pos + LINK_LABEL_END_OFFSET),
      })
      view.focus()
    }
  }
  const codeBlock = function codeBlock(): void {
    if (viewRef.current) {
      wrapSelection(viewRef.current, '```\n', '\n```')
    }
  }
  const bulletList = function bulletList(): void {
    if (viewRef.current) {
      prefixLines(viewRef.current, '- ')
    }
  }
  const numberedList = function numberedList(): void {
    if (viewRef.current) {
      prefixLines(viewRef.current, '1. ')
    }
  }

  return { bold, italic, heading, link, codeBlock, bulletList, numberedList }
}

export const MarkdownEditor = (props: Props): JSX.Element => {
  const { value, minHeight = '240px' } = props
  const [mobilePreview, setMobilePreview] = useState(false)
  const { html: preview } = useMarkdownPreview(value)

  const { containerRef, viewRef } = useMarkdownEditorView(props, minHeight)
  const commands = useMarkdownCommands(viewRef)

  return (
    <div className='flex flex-col border border-border rounded overflow-hidden bg-bg normal-case font-normal'>
      <EditorToolbar commands={commands} />

      {/* Mobile pane toggle — hidden on ≥640px */}
      <div className='hidden max-sm:flex gap-1 px-[6px] py-1 border-b border-border bg-surface'>
        <button
          type='button'
          className={mobileToggleClass(!mobilePreview)}
          onClick={() => {
            setMobilePreview(false)
          }}
        >
          Edit
        </button>
        <button
          type='button'
          className={mobileToggleClass(mobilePreview)}
          onClick={() => {
            setMobilePreview(true)
          }}
        >
          Preview
        </button>
      </div>

      <div className='flex flex-1' style={{ minHeight }}>
        <div className={`flex-1 min-w-0 flex flex-col${mobilePreview ? ' max-sm:hidden' : ''}`} ref={containerRef} />
        <PreviewPane preview={preview} mobilePreview={mobilePreview} />
      </div>
    </div>
  )
}
