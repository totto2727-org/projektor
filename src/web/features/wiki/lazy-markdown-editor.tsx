'use client'

import type { JSX, ComponentType } from 'react'
import { createElement, useCallback, useEffect, useState } from 'react'

import { hostDiagnostics } from '#contracts/host-diagnostics.ts'

import type * as MarkdownEditorModule from './markdown-editor.tsx'

// React Compiler does not yet lower dynamic imports inside components or effects.
// This module loader is still called lazily by the mount effect below.
const loadMarkdownEditor = async (): Promise<typeof MarkdownEditorModule.MarkdownEditor> => {
  const { MarkdownEditor } = await import('./markdown-editor.tsx')
  return MarkdownEditor
}

// Keep the native input usable while the enhanced editor loads.
// Once editing starts, retain that control until this editor unmounts.
const EditorFallback = ({
  value,
  onChange,
  minHeight,
  ariaLabelledBy,
  ariaLabel = 'Markdown editor',
  onFocus,
}: MarkdownEditorModule.Props & { onFocus: () => void }): JSX.Element => {
  const handleInput = useCallback(
    (event: React.InputEvent<HTMLTextAreaElement>): void => {
      onChange(event.currentTarget.value)
    },
    [onChange],
  )
  return (
    <div className='flex flex-col border border-border rounded overflow-hidden bg-bg normal-case font-normal'>
      <div
        className={
          'px-2 py-[2px] text-[0.7rem] text-text-muted bg-surface border-b border-border ' +
          'shrink-0 uppercase tracking-[0.06em]'
        }
      >
        Markdown editor
      </div>
      <textarea
        value={value}
        onInput={handleInput}
        onFocus={onFocus}
        aria-labelledby={ariaLabelledBy}
        aria-label={ariaLabel}
        // oxlint-disable-next-line react-perf/jsx-no-new-object-as-prop -- The fallback textarea height follows its current minHeight prop.
        style={{ minHeight }}
        className='w-full px-3 py-2 border-0 resize-y box-border bg-bg text-text-base font-mono
					text-base sm:text-sm leading-[1.6] focus:outline-hidden'
      />
    </div>
  )
}

const useMarkdownEditor = (): ComponentType<MarkdownEditorModule.Props> | undefined => {
  const [editor, setEditor] = useState<ComponentType<MarkdownEditorModule.Props>>()

  useEffect(() => {
    // oxlint-disable-next-line rules/no-let -- Cleanup must invalidate the in-flight dynamic import before it can update state.
    let cancelled = false
    const loadEditor = async (): Promise<void> => {
      try {
        const loadedEditor = await loadMarkdownEditor()
        // A bare component would be read as a state updater.
        if (!cancelled) {
          setEditor(() => loadedEditor)
        }
      } catch (error) {
        /*
         * PROJ-506: an unhandled rejection here (chunk-load failure on a flaky
         * connection in prod, or the import resolving after a test's jsdom
         * environment has already torn down) otherwise surfaces as an uncaught
         * error with no indication of what failed. The user already has a
         * working fallback textarea regardless, so there's nothing to recover.
         */
        if (!cancelled) {
          hostDiagnostics.error('Failed to load the markdown editor', error)
        }
      }
    }
    void loadEditor()
    return () => {
      cancelled = true
    }
  }, [])

  return editor
}

export const LazyMarkdownEditor = (props: MarkdownEditorModule.Props): JSX.Element => {
  const editor = useMarkdownEditor()
  const [fallbackInteracted, setFallbackInteracted] = useState(false)
  const retainFallback = useCallback((): void => {
    setFallbackInteracted(true)
  }, [])
  // Retain the native control after interaction, including blur before a Save click.
  return editor && !fallbackInteracted ? (
    createElement(editor, props)
  ) : (
    <EditorFallback
      value={props.value}
      onChange={props.onChange}
      ariaLabelledBy={props.ariaLabelledBy}
      ariaLabel={props.ariaLabel}
      minHeight={props.minHeight}
      onFocus={retainFallback}
    />
  )
}
