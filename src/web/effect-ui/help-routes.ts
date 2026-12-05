/// <reference types="effect/ui/html/HtmlServerViteDocument" />

import { Array, Effect, Option } from 'effect'
import type { Layer } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
// oxlint-disable-next-line rules/no-effect-subpath-import -- The native SSR renderer uses Effect's HTML entry point.
import { HtmlServer } from 'effect/ui/html'
import type { document as viteDocument } from 'virtual:effect/ui/document'

import { defaultBrand } from '#contracts/deployment-brand.ts'
import type { BrandConfig } from '#contracts/deployment-brand.ts'
import { HTTP_INTERNAL_SERVER_ERROR } from '#contracts/http-status.ts'

import { HelpPage } from './help-page.ts'

const HELP_PATH = '/help'
const HELP_HEADERS = { 'cache-control': 'private, no-store' }

/**
 * Render the public Help page without constructing a session or a Core client.
 *
 * @param {typeof viteDocument} document The Effect UI document renderer from the Vite SSR build.
 * @param {BrandConfig} brand Optional deployment branding resolved by the host.
 * @returns {Effect.Effect} The rendered HTML response for the current request.
 */
export const helpResponse = (
  document: typeof viteDocument,
  brand: BrandConfig = defaultBrand,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, HttpServerRequest.HttpServerRequest> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const returnTo = Option.match(HttpServerRequest.toURL(request), {
      onNone: () => HELP_PATH,
      onSome: (url) => `${HELP_PATH}${url.search}`,
    })
    const rendered = yield* HtmlServer.renderToHtml(HelpPage, { brand, returnTo })
    if (Array.isReadonlyArrayNonEmpty(rendered.failures)) {
      yield* Effect.logError('Effect UI Help page failed to render.', rendered.failures)
      return HttpServerResponse.text('Unable to render Help.', {
        status: HTTP_INTERNAL_SERVER_ERROR,
        headers: HELP_HEADERS,
      })
    }
    return HttpServerResponse.text(document(rendered), { contentType: 'text/html', headers: HELP_HEADERS })
  })

/**
 * Register only the public Help route, leaving all other handlers to their owner.
 *
 * @param {typeof viteDocument} document The Effect UI document renderer from the Vite SSR build.
 * @param {BrandConfig} brand Optional deployment branding for this router.
 * @returns {Layer.Layer} The layer that registers the Help route.
 */
export const helpRoutes = (
  document: typeof viteDocument,
  brand?: BrandConfig,
): Layer.Layer<never, never, HttpRouter.HttpRouter> => HttpRouter.add('GET', HELP_PATH, helpResponse(document, brand))
