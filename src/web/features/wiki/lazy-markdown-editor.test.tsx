// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useCallback, useState } from 'react'
import type { JSX } from 'react'
import { describe, afterEach, expect, test, vi } from 'vite-plus/test'

import { LazyMarkdownEditor } from './lazy-markdown-editor.tsx'
import type { Props } from './markdown-editor.tsx'

const chunk = vi.hoisted(() => Promise.withResolvers<{ MarkdownEditor: (props: Props) => JSX.Element }>())
vi.mock(import('./markdown-editor.tsx'), async () => chunk.promise)

describe('covers Lazy Markdown editor', () => {
  afterEach(cleanup)

  test('commits fallback input before blur and preserves it when the editor chunk resolves', async () => {
    const changed = vi.fn<(value: string) => void>()
    const Editor = (): JSX.Element => {
      const [value, setValue] = useState('')
      const onChange = useCallback((next: string): void => {
        changed(next)
        setValue(next)
      }, [])
      return <LazyMarkdownEditor value={value} minHeight='120px' onChange={onChange} />
    }
    render(<Editor />)
    const fallback = screen.getByRole('textbox', { name: 'Markdown editor' })
    fireEvent.focus(fallback)
    fireEvent.input(fallback, { target: { value: 'Early native draft' } })
    expect(changed).toHaveBeenLastCalledWith('Early native draft')
    await act(async () => {
      chunk.resolve({ MarkdownEditor: ({ value }) => <textarea aria-label='Loaded editor' value={value} readOnly /> })
      await Promise.resolve()
    })
    expect(screen.queryByRole('textbox', { name: 'Loaded editor' })).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Markdown editor' })).toBe(fallback)
    fireEvent.blur(fallback)
    expect({
      loaded: Boolean(screen.queryByRole('textbox', { name: 'Loaded editor' })),
      sameFallback: screen.getByRole('textbox', { name: 'Markdown editor' }) === fallback,
    }).toStrictEqual({ loaded: false, sameFallback: true })
    expect(fallback).toHaveProperty('value', 'Early native draft')
  })
})
