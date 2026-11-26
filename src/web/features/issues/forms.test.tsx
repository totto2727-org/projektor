// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react'
import { Schema } from 'effect'
import { beforeEach, describe, expect, expectTypeOf, test, vi } from 'vite-plus/test'

import { runInOrder } from '#tests/run-effect.ts'

import { PointsText, TitleText, useIssueForm } from './forms.ts'

const { installIssueMatchMedia } = await vi.hoisted(async () => import('./test/browser.ts'))

describe('covers TanStack issue forms with Effect Standard Schema validators', () => {
  beforeEach(installIssueMatchMedia)

  test('requires the schema encoded shape to match the editable fields', () => {
    type TitleSchema = Parameters<typeof useIssueForm<{ title: string }>>[1]
    expectTypeOf(Schema.Struct({ title: TitleText })).toExtend<TitleSchema>()
    expectTypeOf(Schema.Struct({ title: Schema.Number })).not.toExtend<TitleSchema>()
    expectTypeOf(Schema.Struct({ different: TitleText })).not.toExtend<TitleSchema>()
  })

  test('validates through TanStack without field useState and preserves dirty values across canonical defaults', async () => {
    const hook = renderHook(({ title }) => useIssueForm({ title }, Schema.Struct({ title: TitleText })), {
      initialProps: { title: 'Initial title' },
    })
    const [, setter] = hook.result.current.field('title')
    act(() => setter('   '))
    let valid = true
    await act(async () => {
      valid = await hook.result.current.validate()
    })
    expect(valid).toBe(false)
    act(() => setter('Unsaved title'))
    hook.rerender({ title: 'Canonical title' })
    expect(hook.result.current.field('title')[0]).toBe('Unsaved title')
    expect(hook.result.current.field('title')[1]).toBe(setter)
    await act(async () => {
      valid = await hook.result.current.validate()
    })
    expect(valid).toBe(true)
  })

  test('keeps original signed, decimal, exponent and empty story point editing', async () => {
    expect.hasAssertions()
    const hook = renderHook(() => useIssueForm({ points: '' }, Schema.Struct({ points: PointsText })))
    await runInOrder(['', '-1', '.5', '1e2'], async (points): Promise<void> => {
      act(() => hook.result.current.field('points')[1](points))
      let valid = false
      await act(async () => {
        valid = await hook.result.current.validate()
      })
      expect(valid).toBe(true)
    })
    act(() => hook.result.current.field('points')[1]('not-a-number'))
    let valid = true
    await act(async () => {
      valid = await hook.result.current.validate()
    })
    expect(valid).toBe(false)
  })
})
