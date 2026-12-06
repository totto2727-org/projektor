import { describe, expect, test } from '@effect/vitest'

import { runTestEffect } from '#tests/run-effect.ts'

import { assertSameOriginMutation, checkSameOriginMutation } from './mutation.ts'

const url = 'https://front.example.test/issues'

describe('native browser mutation origin policy', () => {
  test.each(['POST', 'PUT', 'PATCH', 'DELETE'])('allows explicit same-origin %s requests', async (method) => {
    const request = new Request(url, {
      method,
      headers: { origin: 'https://front.example.test', 'sec-fetch-site': 'same-origin' },
    })
    expect(() => {
      assertSameOriginMutation(request)
    }).not.toThrow()
    await expect(runTestEffect(checkSameOriginMutation(request))).resolves.toBeUndefined()
  })

  test.each([
    ['missing origin', 'POST', undefined],
    ['cross-origin', 'POST', { origin: 'https://evil.example.test' }],
    ['different scheme', 'POST', { origin: 'http://front.example.test' }],
    ['different port', 'POST', { origin: 'https://front.example.test:8443' }],
    ['opaque origin', 'POST', { origin: 'null' }],
    ['deceptive hostname', 'POST', { origin: 'https://front.example.test.evil.test' }],
    ['cross-site fetch metadata', 'POST', { origin: 'https://front.example.test', 'sec-fetch-site': 'cross-site' }],
    ['read method GET', 'GET', { origin: 'https://front.example.test' }],
    ['read method HEAD', 'HEAD', { origin: 'https://front.example.test' }],
  ] satisfies Readonly<Readonly<[string, string, HeadersInit | undefined]>[]>)(
    'rejects %s',
    async (_label, method, headers) => {
      const request = new Request(url, { method, headers })
      expect(() => {
        assertSameOriginMutation(request)
      }).toThrow('A same-origin mutation request is required.')
      const operation = runTestEffect(checkSameOriginMutation(request))
      await expect(operation).rejects.toHaveProperty('_tag', 'ApiError')
      await expect(operation).rejects.toMatchObject({
        kind: 'request',
        message: 'A same-origin mutation request is required.',
        status: 403,
      })
    },
  )
})
