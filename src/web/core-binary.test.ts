import { describe, expect, it, test, vi } from '@effect/vitest'
import { Data, Effect } from 'effect'

import { CORE_ACTOR_HEADER } from '#core/contract.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { transferCoreBinary } from './core-binary.ts'
import { makeRequestServices, RequestServices } from './request.ts'
import type { Env } from './request.ts'
import type { ApiError } from './server/errors.ts'

class CoreFetchBinding extends Data.Class<{ send: Env['CORE']['fetch'] }> {
  public async fetch(request: Request): Promise<Response> {
    return this.send(request)
  }
}

const execute = function execute(request: Request, binding: Env['CORE']): Effect.Effect<Response, ApiError> {
  return Effect.gen(function* () {
    const services = yield* makeRequestServices(request, { CORE: binding, ENVIRONMENT: 'production' })
    // oxlint-disable-next-line rules/no-effect-provide -- Use only the current test request and substitute Core fetch binding for the transfer.
    return yield* transferCoreBinary('/files/a?workspaceId=w').pipe(Effect.provideService(RequestServices, services))
  })
}

describe('web same-binding binary transport', () => {
  it.effect('preserves response streams and forwards only raw Access proof, never claimed identity headers', () =>
    Effect.gen(function* () {
      const stream = new ReadableStream<Uint8Array>()
      const fetch = vi.fn<(request: Request) => Promise<Response>>().mockResolvedValue(new Response(stream))
      const incoming = new Request('https://front.test/api/files/a', {
        headers: { cookie: 'other=value; CF_Authorization=verified.jwt', 'x-user-id': 'forged' },
      })
      const response = yield* execute(incoming, new CoreFetchBinding({ send: fetch }))

      expect(response.body).toBe(stream)
      expect(fetch).toHaveBeenCalledOnce()

      const [[forwarded]] = fetch.mock.calls

      expect(forwarded.url).toBe('https://core.internal/files/a?workspaceId=w')
      expect(forwarded.headers.get('x-user-id')).toBeNull()
      expect(forwarded.headers.get(CORE_ACTOR_HEADER)).toBe(
        JSON.stringify({ requestUrl: incoming.url, method: 'GET', accessJwt: 'verified.jwt' }),
      )
    }),
  )

  test('retains original request cancellation on the native binding request', async () => {
    const abort = new AbortController()
    const incoming = new Request('https://front.test/api/files/a', { signal: abort.signal })
    const dispatched = Promise.withResolvers<Request>()
    const pendingResponse = Promise.withResolvers<Response>()
    const fetch = vi.fn<(request: Request) => Promise<Response>>().mockImplementation(async (request) => {
      dispatched.resolve(request)
      return pendingResponse.promise
    })
    const transfer = runTestEffect(execute(incoming, { fetch }))
    const forwarded = await dispatched.promise

    expect(forwarded.signal.aborted).toBe(false)

    abort.abort('disconnected')

    expect(forwarded.signal.aborted).toBe(true)
    expect(forwarded.signal.reason).toBe('disconnected')

    pendingResponse.resolve(new Response())
    await transfer
  })

  it.effect('does not expose transport diagnostics or malformed failure response contents', () =>
    Effect.gen(function* () {
      const incoming = new Request('https://front.test/api/files/a')
      const fetch = vi.fn<(request: Request) => Promise<Response>>()
      fetch.mockRejectedValueOnce(new DOMException('private driver diagnostic', 'NetworkError'))
      const failure = yield* execute(incoming, { fetch }).pipe(Effect.flip)

      expect(failure.status).toBe(502)
      expect(failure.message).not.toContain('private driver')

      fetch.mockResolvedValueOnce(new Response('private SQL diagnostic', { status: 500 }))
      const malformed = yield* execute(incoming, { fetch }).pipe(Effect.flip)

      expect(malformed.status).toBe(500)
      expect(malformed.message).toBe('The operation could not be completed.')
    }),
  )
})
