import { Effect, Schema } from 'effect'
import { HttpServerResponse } from 'effect/http'
import { decodeCoreReply } from 'projektor/core-client'
import { describe, expect, test } from 'vite-plus/test'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { runTestEffect } from '#tests/run-effect.ts'

/** Workers prebundles the native client. Error handling must use that same class identity. */
describe('native client failure identity at the public HTTP adapter', () => {
  test('preserves decoded conflict metadata and retry headers in JSON', async () => {
    const message = '競合 "conflict"\n'
    const details = { revision: '旧版' }
    const wire = JSON.stringify({
      // oxlint-disable-next-line rules/require-tagged-data -- Exercise the native error decoder with an independently serialized failure.
      _tag: 'Failure',
      failure: {
        status: 409,
        message,
        details,
        retryAfter: 7,
        occurrenceId: 'urn:uuid:00000000-0000-4000-8000-000000000001',
      },
    })
    const decoded = decodeCoreReply(Schema.String, Effect.succeed(wire))
    const error = await runTestEffect(Effect.flip(decoded))
    const response = serviceErrToResponse(error).pipe(
      HttpServerResponse.setHeader('X-Prior', 'present'),
      HttpServerResponse.setCookieUnsafe('a', '1'),
      HttpServerResponse.setCookieUnsafe('b', '2'),
    )
    const actual = HttpServerResponse.toWeb(response)
    expect(actual.status).toBe(409)
    expect(actual.headers.get('Retry-After')).toBe('7')
    expect([actual.headers.get('Content-Type'), actual.headers.get('X-Prior')]).toStrictEqual([
      'application/json',
      'present',
    ])
    expect(actual.headers.getSetCookie()).toStrictEqual(['a=1', 'b=2'])
    await expect(actual.json()).resolves.toStrictEqual({ error: message, ...details })
  })

  test.each([401, 403, 502])(
    'preserves a validated Core %i rather than falling through to HTTP 500',
    async (status) => {
      const wire = JSON.stringify({
        // oxlint-disable-next-line rules/require-tagged-data -- Supply the HTTP failure discriminator independently of the response encoder.
        _tag: 'Failure',
        failure: {
          status,
          message: 'Public failure',
          occurrenceId: 'urn:uuid:00000000-0000-4000-8000-000000000001',
          retryAfter: 7,
        },
      })
      const reply = decodeCoreReply(Schema.String, Effect.succeed(wire))
      const error = await runTestEffect(Effect.flip(reply))
      const response = HttpServerResponse.toWeb(serviceErrToResponse(error))
      expect(response.status).toBe(status)
      expect(response.headers.get('Retry-After')).toBe('7')
      await expect(response.json()).resolves.toStrictEqual({ error: 'Public failure' })
    },
  )
})
