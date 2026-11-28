import { Predicate, String } from 'effect'
import { useCallback } from 'react'
import type { ChangeEvent } from 'react'

import { asyncEventHandler } from '@/async-event-handler.ts'

import type { Props as MarkdownEditorProps } from './markdown-editor.tsx'

export const LazyMarkdownEditor = ({ value, onChange, onImageFile }: MarkdownEditorProps): React.JSX.Element => {
  const change = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>): void => {
      onChange(event.target.value)
    },
    [onChange],
  )
  return (
    <>
      <textarea aria-label='Markdown' value={value} onChange={change} />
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
  )
}
