import { Array, Effect, Predicate } from 'effect'
import type { Layer } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import { decodeCoreReply, makeCoreClient } from 'projektor/core-client'

import type { BrandConfig } from '#contracts/deployment-brand.ts'
import {
  HTTP_BAD_GATEWAY,
  HTTP_FORBIDDEN,
  HTTP_GONE,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_METHOD_NOT_ALLOWED,
  HTTP_NOT_FOUND,
} from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { SharedIssue } from '#contracts/web-schemas/share.ts'
import { renderMarkdownDocument } from '@/components/markdown/render.ts'
import type { MarkdownRenderError } from '@/components/markdown/render.ts'

import { shareDocument } from './share-document.ts'
import { layerShareBrand, SharedIssuePage, ShareProblemPage } from './share-page.ts'

export interface ShareBindings {
  core: { fetch: (request: Request) => Promise<Response> }
  brand: BrandConfig
}

const PRIVATE_HEADERS = {
  'cache-control': 'private, no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
}
const PAGE_HEADERS = {
  ...PRIVATE_HEADERS,
  'content-security-policy':
    "default-src 'none'; img-src 'self' https: http:; font-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
}
const capability = { redactedParams: ['token'] }
const pathToken = Effect.map(HttpRouter.params, (params) => params.token)
const htmlResponse = (html: string, status?: number): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.text(html, { contentType: 'text/html; charset=utf-8', status, headers: PAGE_HEADERS })

const isUnavailableToken = (status: number): boolean =>
  status === HTTP_NOT_FOUND || status === HTTP_GONE || status === HTTP_FORBIDDEN

const problemPage = (status: number): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.map(HtmlServer.renderToHtml(ShareProblemPage, { missing: status === HTTP_NOT_FOUND }), (rendered) =>
    htmlResponse(shareDocument(rendered) ?? 'Unable to load the shared issue.', status),
  )

const descriptionFailure = (failure: MarkdownRenderError): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.andThen(
    Effect.logError('The public issue description failed to render.', failure),
    problemPage(HTTP_INTERNAL_SERVER_ERROR),
  )

const renderIssuePage = (
  issue: typeof SharedIssue.Type,
  deploymentBrand: BrandConfig,
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function* () {
    const rendered = yield* HtmlServer.renderToHtml(SharedIssuePage, {
      issue,
      brand: layerShareBrand(deploymentBrand, issue),
    })
    if (Array.isReadonlyArrayNonEmpty(rendered.failures)) {
      yield* Effect.logError('The public issue view failed to render.', rendered.failures)
      return yield* problemPage(HTTP_INTERNAL_SERVER_ERROR)
    }
    const body = isNonEmptyText(issue.body) ? yield* renderMarkdownDocument(issue.body) : undefined
    const html = shareDocument(rendered, body)
    if (Predicate.isNullish(html)) {
      yield* Effect.logError('The public issue HTML is missing its description slot.')
      return yield* problemPage(HTTP_INTERNAL_SERVER_ERROR)
    }
    return htmlResponse(html)
  }).pipe(Effect.catchTag('MarkdownRenderError', descriptionFailure))

const issuePage = <Services>(
  token: string | undefined,
  loadBindings: Effect.Effect<ShareBindings, never, Services>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, Services> => {
  if (!isNonEmptyText(token)) {
    return problemPage(HTTP_NOT_FOUND)
  }
  return Effect.gen(function* () {
    const { core, brand } = yield* loadBindings
    return yield* decodeCoreReply(SharedIssue, makeCoreClient(core).webSharedIssue(token)).pipe(
      Effect.matchEffect({
        onSuccess: (issue) => renderIssuePage(issue, brand),
        onFailure: (error) => problemPage(isUnavailableToken(error.status) ? HTTP_NOT_FOUND : HTTP_BAD_GATEWAY),
      }),
    )
  })
}

const logoHeaders = (response: Response): Headers => {
  const headers = new Headers(PRIVATE_HEADERS)
  headers.set('content-type', response.headers.get('content-type') ?? 'application/octet-stream')
  return headers
}

const logoResponse = <Services>(
  loadBindings: Effect.Effect<ShareBindings, never, Services>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  Services | HttpServerRequest.HttpServerRequest | HttpRouter.RouteContext
> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return HttpServerResponse.empty({
        status: HTTP_METHOD_NOT_ALLOWED,
        headers: { ...PRIVATE_HEADERS, allow: 'GET, HEAD' },
      })
    }
    const token = yield* pathToken
    if (!isNonEmptyText(token)) {
      return HttpServerResponse.empty({ status: HTTP_NOT_FOUND, headers: PRIVATE_HEADERS })
    }
    const { core } = yield* loadBindings
    const incoming = yield* HttpServerRequest.toWeb(request)
    const upstream = yield* Effect.tryPromise(async (signal) =>
      core.fetch(
        new Request(`https://core.internal/share-logo/${encodeURIComponent(token)}`, {
          method: request.method,
          signal: AbortSignal.any([incoming.signal, signal]),
        }),
      ),
    )
    if (!upstream.ok) {
      yield* Effect.tryPromise(async () => upstream.body?.cancel()).pipe(Effect.ignore)
      const status = isUnavailableToken(upstream.status) ? HTTP_NOT_FOUND : HTTP_BAD_GATEWAY
      return HttpServerResponse.empty({ status, headers: PRIVATE_HEADERS })
    }
    const headers = logoHeaders(upstream)
    if (request.method === 'HEAD') {
      return HttpServerResponse.empty({ status: upstream.status, headers })
    }
    return HttpServerResponse.raw(new Response(upstream.body, { status: upstream.status, headers }), {
      status: upstream.status,
    })
  }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: HTTP_BAD_GATEWAY, headers: PRIVATE_HEADERS })))

/**
 * Register the public issue and logo routes without any authenticated Web request services.
 * @param {Effect.Effect<ShareBindings, never, Services>} loadBindings Resolve the deployment brand and private Core binding for this request.
 * @returns {Layer.Layer} A native route registration layer.
 */
export const shareRoutes = <Services>(
  loadBindings: Effect.Effect<ShareBindings, never, Services>,
): Layer.Layer<
  never,
  never,
  HttpRouter.HttpRouter | HttpRouter.Request.From<'Requires', Exclude<Services, HttpRouter.Provided>>
> =>
  HttpRouter.addAll([
    HttpRouter.route('GET', '/share', problemPage(HTTP_NOT_FOUND)),
    HttpRouter.route(
      'GET',
      '/share/:token',
      Effect.flatMap(pathToken, (token) => issuePage(token, loadBindings)),
      capability,
    ),
    HttpRouter.route('*', '/api/share/:token/logo', logoResponse(loadBindings), capability),
  ])
