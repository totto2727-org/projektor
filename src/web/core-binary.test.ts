import { Effect } from 'effect'
import { describe, expect, test, vi } from 'vite-plus/test'

import { CORE_ACTOR_HEADER } from '#core/contract.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { transferCoreBinary } from './core-binary.ts'
import { makeRequestServices, RequestServices } from './request.ts'
import type { ApiError } from './server/errors.ts'

const execute = function execute(
  request: Request,
  fetch: (request: Request) => Promise<Response>,
): Effect.Effect<Response, ApiError> {
  return Effect.gen(function* () {
    const services = yield* makeRequestServices(request, { CORE: { fetch }, ENVIRONMENT: 'production' })
    return yield* transferCoreBinary('/files/a?workspaceId=w').pipe(Effect.provideService(RequestServices, services))
  })
}

describe('web same-binding binary transport', () => {
  test('preserves response streams and forwards only raw Access proof, never claimed identity headers', async () => {
    const stream = new ReadableStream<Uint8Array>()
    // oxlint-disable-next-line typescript/require-await -- The native fetch mock returns its prebuilt Response without async work.
    const fetch = vi.fn<(request: Request) => Promise<Response>>(async () => new Response(stream))
    const incoming = new Request('https://front.test/api/files/a', {
      headers: { cookie: 'other=value; CF_Authorization=verified.jwt', 'x-user-id': 'forged' },
    })
    const response = await runTestEffect(execute(incoming, fetch))
    expect(response.body).toBe(stream)
    expect(fetch).toHaveBeenCalledOnce()
    const [[forwarded]] = fetch.mock.calls
    expect(forwarded.url).toBe('https://core.internal/files/a?workspaceId=w')
    expect(forwarded.headers.get('x-user-id')).toBeNull()
    expect(forwarded.headers.get(CORE_ACTOR_HEADER)).toBe(
      JSON.stringify({ requestUrl: incoming.url, method: 'GET', accessJwt: 'verified.jwt' }),
    )
  })

  test('retains original request cancellation on the native binding request', async () => {
    expect.hasAssertions()
    const abort = new AbortController()
    const incoming = new Request('https://front.test/api/files/a', { signal: abort.signal })
    // oxlint-disable-next-line typescript/require-await -- The native fetch mock observes cancellation synchronously before returning its Response.
    const fetch = vi.fn<(request: Request) => Promise<Response>>(async (request: Request) => {
      abort.abort('disconnected')
      expect(request.signal.aborted).toBe(true)
      return new Response()
    })
    await runTestEffect(execute(incoming, fetch))
  })

  test('does not expose transport diagnostics or malformed failure response contents', async () => {
    const incoming = new Request('https://front.test/api/files/a')
    const failure = await runTestEffect(
      // oxlint-disable-next-line typescript/require-await -- Native fetch turns a synchronous driver throw into its rejected Promise contract.
      execute(incoming, async () => {
        // oxlint-disable-next-line rules/require-tagged-error -- Native fetch rejects ordinary Error values; the adapter must redact this driver diagnostic.
        throw new Error('private driver diagnostic')
      }).pipe(Effect.flip),
    )
    expect(failure.status).toBe(502)
    expect(failure.message).not.toContain('private driver')
    const malformed = await runTestEffect(
      // oxlint-disable-next-line typescript/require-await -- The native fetch stub uses its required Promise-returning interface for a prebuilt Response.
      execute(incoming, async () => new Response('private SQL diagnostic', { status: 500 })).pipe(Effect.flip),
    )
    expect(malformed.status).toBe(500)
    expect(malformed.message).toBe('The operation could not be completed.')
  })
})
