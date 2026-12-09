import { describe, expect, test } from '@effect/vitest'

import { HTTP_INTERNAL_SERVER_ERROR } from '#contracts/http-status.ts'

import worker from './worker.ts'

describe('covers Web Worker request handling', () => {
  test('returns an unavailable response before routing with a missing assets binding', async () => {
    const env = { ENVIRONMENT: 'production', CORE: { fetch: globalThis.fetch } }
    const response = await worker.fetch(
      new Request('https://front.example.test/'),
      env as Parameters<typeof worker.fetch>[1],
    )

    expect(response.status).toBe(HTTP_INTERNAL_SERVER_ERROR)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    await expect(response.text()).resolves.toBe('Frontend is unavailable.')
  })
})
