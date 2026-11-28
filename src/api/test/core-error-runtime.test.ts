import { Effect, Schema } from 'effect'
import { Hono } from 'hono'
import { decodeCoreReply } from 'projektor/core-client'
import { describe, expect, test } from 'vite-plus/test'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import type { HonoEnv } from '#types'

/** Workers prebundles the native client. Error handling must use that same class identity. */
describe('native client failure identity at the public HTTP adapter', () => {
  test.each(['prepared', 'response'])('matches Hono JSON with %s headers', async (mode) => {
    const app = new Hono<HonoEnv>()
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
    app.use('/response/*', async (context, next) => {
      context.res = new Response('previous', { headers: { 'X-Prior': 'present' } })
      return next()
    })
    app.use('*', async (context, next) => {
      context.header('Content-Type', 'text/plain')
      context.header('Set-Cookie', 'a=1', { append: true })
      context.header('Set-Cookie', 'b=2', { append: true })
      context.header('Retry-After', '1')
      return next()
    })
    app.get('/:mode/core', (context) => serviceErrToResponse(context, error))
    app.get('/:mode/hono', (context) => {
      context.header('Retry-After', '7')
      return context.json({ error: message, ...details }, 409)
    })
    const actual = await app.request(`/${mode}/core`)
    const expected = await app.request(`/${mode}/hono`)
    expect(actual.status).toBe(expected.status)
    expect([...actual.headers]).toStrictEqual([...expected.headers])
    expect(actual.headers.getSetCookie()).toStrictEqual(['a=1', 'b=2'])
    await expect(actual.text()).resolves.toBe(await expected.text())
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
      const app = new Hono<HonoEnv>()
      app.get('/', (httpContext) => serviceErrToResponse(httpContext, error))
      const response = await app.request('https://api.test/')
      expect(response.status).toBe(status)
      expect(response.headers.get('Retry-After')).toBe('7')
      await expect(response.json()).resolves.toStrictEqual({ error: 'Public failure' })
    },
  )
})
