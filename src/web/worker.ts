import { makeApplicationHttpEffect } from '@effront/alchemy/cloudflare/application'
import type { WorkerEnvironment } from 'alchemy/Cloudflare/Workers'
import { Request as WorkerRequest } from 'alchemy/Cloudflare/Workers'
import type { Scope } from 'effect'
import { Effect } from 'effect'
import type { HttpServerRequest } from 'effect/http'
import { HttpServerResponse } from 'effect/http'

import type application from './entry.effront'
import { downloadFile } from './file-download.ts'
import { downloadLogo, matchLogoRoute } from './logo-download.ts'
import { RequestServicesLive } from './request.ts'
import { sessionNavigation } from './session-navigation.ts'

type WebWorker = Effect.Effect<{
  fetch: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    HttpServerRequest.HttpServerRequest | WorkerRequest | Scope.Scope | WorkerEnvironment
  >
}>

/**
 * Runtime behavior lives here, independently of deployment resources and environments.
 *
 * @returns {ReturnType<typeof makeWebWorker>} An effect that creates the Web fetch handler with session, file, and application routing.
 */
export const makeWebWorker = (): WebWorker =>
  Effect.gen(function* () {
    const applicationHttpEffect = yield* makeApplicationHttpEffect<typeof application>()
    const fetch = Effect.gen(function* () {
      const request = yield* WorkerRequest
      const url = new URL(request.url)
      if (url.pathname === '/auth/session') {
        return yield* sessionNavigation(request)
      }
      if (url.pathname === '/auth/login') {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return HttpServerResponse.empty({ status: 405, headers: { allow: 'GET, HEAD' } })
        }
        const requested = url.searchParams.get('redirect_url') ?? '/'
        const destination = new URL(requested.startsWith('/') ? requested : '/', url.origin)
        const location =
          destination.origin === url.origin ? `${destination.pathname}${destination.search}${destination.hash}` : '/'
        return HttpServerResponse.redirect(location, { status: 302, headers: { 'cache-control': 'private, no-store' } })
      }
      if (/^\/api\/files\/[^/]+$/u.test(url.pathname)) {
        return yield* downloadFile(request).pipe(Effect.provide(RequestServicesLive))
      }
      const logo = matchLogoRoute(url.pathname)
      if (logo) {
        return request.method === 'GET' || request.method === 'HEAD'
          ? yield* downloadLogo(request, logo).pipe(Effect.provide(RequestServicesLive))
          : HttpServerResponse.empty({ status: 405, headers: { allow: 'GET, HEAD' } })
      }
      return yield* applicationHttpEffect
    }).pipe(
      Effect.catchTags({
        ApiError: (error) =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              { error: error.message },
              { status: error.status, headers: { 'cache-control': 'private, no-store' } },
            ),
          ),
        ScopeError: (error) =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              { error: error.message },
              { status: error.status, headers: { 'cache-control': 'private, no-store' } },
            ),
          ),
      }),
      Effect.orDie,
    )
    return { fetch }
  })
