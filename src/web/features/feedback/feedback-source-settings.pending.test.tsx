// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Data } from 'effect'
import { describe, afterEach, expect, test, vi } from 'vite-plus/test'

import type * as Actions from './actions.ts'
import { rotateFeedbackSourceToken } from './actions.ts'
import { FeedbackSourceSettings } from './feedback-source-settings.tsx'

vi.mock(import('./actions.ts'), () => ({
  rotateFeedbackSourceToken: vi.fn<typeof Actions.rotateFeedbackSourceToken>(),
  revokeFeedbackSource: vi.fn<typeof Actions.revokeFeedbackSource>(),
  setFeedbackSourceActive: vi.fn<typeof Actions.setFeedbackSourceActive>(),
}))

class RotationError extends Data.TaggedError('RotationError')<{ message: string }> {}
const activeSource = Object.freeze({
  id: 'source',
  name: 'Source',
  // oxlint-disable-next-line unicorn/no-null -- No description is represented as null in the source DTO.
  description: null,
  isActive: true,
  // oxlint-disable-next-line unicorn/no-null -- Null means the source has no origin restrictions.
  allowedOrigins: null,
  tokenPreview: 'old…',
  createdAt: 1,
  // oxlint-disable-next-line unicorn/no-null -- An active source has no revocation timestamp.
  revokedAt: null,
})

// The transport is deferred so repeated confirmation arrives before completion.
describe('covers feedback source actions in progress', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  test('single-flights rapid rotation confirmation and reveals only its resulting token', async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof rotateFeedbackSourceToken>>>()
    vi.mocked(rotateFeedbackSourceToken).mockReturnValue(pending.promise)
    render(<FeedbackSourceSettings projectId='project' source={activeSource} />)
    fireEvent.click(screen.getByRole('button', { name: 'Rotate token' }))
    const confirm = screen.getByRole('button', { name: 'Yes' })
    act(() => {
      confirm.click()
      confirm.click()
    })
    expect(rotateFeedbackSourceToken).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Rotating…' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'No' }).hasAttribute('disabled')).toBe(true)
    await act(async () => {
      pending.resolve({ ok: true, value: { token: 'new-token' } })
      await pending.promise
    })
    expect(screen.getByText('new-token')).toBeInstanceOf(Element)
    expect(screen.queryByRole('button', { name: 'Rotating…' })).toBeNull()
  })

  test('releases rotation confirmation after a failure so a deliberate retry can succeed', async () => {
    vi.mocked(rotateFeedbackSourceToken).mockRejectedValueOnce(new RotationError({ message: 'Unavailable' }))
    vi.mocked(rotateFeedbackSourceToken).mockResolvedValueOnce({ ok: true, value: { token: 'retry-token' } })
    render(<FeedbackSourceSettings projectId='project' source={activeSource} />)
    fireEvent.click(screen.getByRole('button', { name: 'Rotate token' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Unavailable')
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }))
    await expect(screen.findByText('retry-token')).resolves.toBeInstanceOf(Element)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
