/// <reference types="effect/ui/html/HtmlServerViteDocument" />

import { Array, Effect } from 'effect'
import type { HttpServerRequest } from 'effect/http'
import { HttpServerResponse } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import type { document as viteDocument } from 'virtual:effect/ui/document'

import { HTTP_INTERNAL_SERVER_ERROR, HTTP_OK } from '#contracts/http-status.ts'
import type { PageFailure, RequestServices } from '@/request.ts'

import { FeedbackProblem } from './index-page.ts'

export type Document = typeof viteDocument
export type FeedbackHandler = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  PageFailure,
  RequestServices | HttpServerRequest.HttpServerRequest
>
export const HEADERS = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' }
// A no-referrer document sends an opaque Origin on native form POSTs.
const FORM_HEADERS = { ...HEADERS, 'referrer-policy': 'same-origin' }
export const renderOptions = { includeProps: false }

export const render = (
  document: Document,
  page: HtmlServer.Rendered<unknown>,
  options?: Readonly<{ status?: number; nativeForms?: boolean }>,
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (Array.isReadonlyArrayNonEmpty(page.failures)) {
    return Effect.logError('Unable to render Feedback.', { failures: page.failures.length }).pipe(
      Effect.as(
        HttpServerResponse.text('Unable to render Feedback.', { status: HTTP_INTERNAL_SERVER_ERROR, headers: HEADERS }),
      ),
    )
  }
  return Effect.succeed(
    HttpServerResponse.text(document(page), {
      status: options?.status ?? HTTP_OK,
      contentType: 'text/html',
      headers: options?.nativeForms === true ? FORM_HEADERS : HEADERS,
    }),
  )
}

const report = (document: Document, failure: PageFailure): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HtmlServer.renderToHtml(
    FeedbackProblem,
    {
      message:
        failure.status < HTTP_INTERNAL_SERVER_ERROR ? failure.message : 'Unable to complete the feedback request.',
    },
    renderOptions,
  ).pipe(Effect.flatMap((page) => render(document, page, { status: failure.status })))

export const withReport = (
  document: Document,
  handler: FeedbackHandler,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices | HttpServerRequest.HttpServerRequest> =>
  handler.pipe(Effect.matchEffect({ onFailure: (error) => report(document, error), onSuccess: Effect.succeed }))
