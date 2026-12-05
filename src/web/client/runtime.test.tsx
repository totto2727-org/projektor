// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import type { JSX } from 'react'
import { describe, expect, test } from 'vite-plus/test'

import { useRuntime } from './runtime-context.ts'
import { RuntimeProvider } from './runtime.tsx'

const CurrentPage = (): JSX.Element => {
  const { url } = useRuntime()
  return <output>{url}</output>
}

describe('server-supplied display context', () => {
  test('uses the current SSR page props without retaining a previous route', () => {
    const { rerender } = render(
      <RuntimeProvider
        // oxlint-disable-next-line unicorn/no-null -- The SSR contract uses null for an unavailable scope.
        scope={null}
        url='https://app.test/issues'
      >
        <CurrentPage />
      </RuntimeProvider>,
    )
    expect(screen.getByText('https://app.test/issues')).toBeInstanceOf(Element)
    rerender(
      <RuntimeProvider
        // oxlint-disable-next-line unicorn/no-null -- Keep the second SSR route's unavailable scope explicit.
        scope={null}
        url='https://app.test/wiki'
      >
        <CurrentPage />
      </RuntimeProvider>,
    )
    expect(screen.getByText('https://app.test/wiki')).toBeInstanceOf(Element)
    expect(screen.queryByText('https://app.test/issues')).toBeNull()
  })
})
