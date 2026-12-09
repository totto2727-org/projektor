import * as CacheControl from '@totto2727/effect-http/cacheControl'
import * as ConditionalRequest from '@totto2727/effect-http/conditionalRequest'
import { Effect, Match, Option } from 'effect'
import type { Digest } from 'effect/crypto'
import { Headers, HttpServerResponse } from 'effect/http'

import { ApiRequest } from '#api/http/request.ts'
import { HTTP_OK } from '#contracts/http-status.ts'
import { sha256Hex } from '#contracts/sha256.ts'

const CACHE_CONTROL = CacheControl.format({ private: true, noCache: true })
const ETAG_DIGEST_PREFIX_BYTES = 16

// PROJ-439: revalidate successful, authorized GETs without making personalized responses public.
export const etagMiddleware = <E, R>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, E, ApiRequest | Digest.Digest | R> =>
  Effect.gen(function* () {
    const { request } = yield* ApiRequest
    const response = yield* handler
    if (request.method !== 'GET' || response.status !== HTTP_OK) {
      return response
    }
    const bytes = Match.value(response.body).pipe(
      Match.tag('Uint8Array', ({ body }) => new Uint8Array(body)),
      Match.tag('Empty', () => ''),
      Match.option,
    )
    if (Option.isNone(bytes)) {
      return response
    }
    const value = yield* sha256Hex(bytes.value, ETAG_DIGEST_PREFIX_BYTES)
    const ifNoneMatch = request.headers.get('If-None-Match') ?? undefined
    // Conditional reads deliberately ignore write preconditions and do not synthesize HEAD validators.
    return ConditionalRequest.apply(
      HttpServerResponse.setHeaders(response, { 'Cache-Control': CACHE_CONTROL, ETag: `"${value}"` }),
      { method: request.method, headers: Headers.fromInput({ 'if-none-match': ifNoneMatch }) },
    )
  })
