/// <reference types="effect/ui/html/HtmlServerViteDocument" />

import { Array, Effect } from 'effect'
import { HttpServerResponse } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import type { document as viteDocument } from 'virtual:effect/ui/document'

import { HTTP_FORBIDDEN, HTTP_INTERNAL_SERVER_ERROR, HTTP_OK, HTTP_UNAUTHORIZED } from '#contracts/http-status.ts'
import type { PageFailure } from '@/request.ts'

import { HTTP_SEE_OTHER } from './contract.ts'
import { TokenMessage } from './page.ts'

export type Document = typeof viteDocument
export type SettingsEffect<R> = Effect.Effect<HttpServerResponse.HttpServerResponse, PageFailure, R>
const privateHeaders = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' }
// A no-referrer document sends an opaque Origin on native POST navigations.
const formHeaders = { ...privateHeaders, 'referrer-policy': 'same-origin' }
export const renderOptions = { includeProps: false }

export const renderPage = (
  document: Document,
  page: HtmlServer.Rendered<unknown>,
  options?: { status?: number; kind?: 'form' | 'read-only' },
): HttpServerResponse.HttpServerResponse => {
  if (Array.isReadonlyArrayNonEmpty(page.failures)) {
    return HttpServerResponse.text('Unable to render settings.', {
      status: HTTP_INTERNAL_SERVER_ERROR,
      headers: privateHeaders,
    })
  }
  const headers = options?.kind === 'form' ? formHeaders : privateHeaders
  return HttpServerResponse.text(document(page), {
    status: options?.status ?? HTTP_OK,
    contentType: 'text/html',
    headers,
  })
}

export const afterMutation = (destination: string): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.redirect(destination, { status: HTTP_SEE_OTHER, headers: privateHeaders })

const failureMessage = ({ status, message }: PageFailure): string => {
  if (status === HTTP_UNAUTHORIZED) {
    return 'Log in with an interactive browser session to change these settings.'
  }
  if (status === HTTP_FORBIDDEN) {
    return 'This request is not permitted for your session or workspace role.'
  }
  return status < HTTP_INTERNAL_SERVER_ERROR ? message : 'Unable to complete the settings request.'
}

const report = (
  document: Document,
  back: string,
  error: PageFailure,
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  const message = failureMessage(error)
  const page = HtmlServer.renderToHtml(
    TokenMessage,
    { back, title: 'Settings request not completed', message },
    renderOptions,
  )
  return Effect.map(page, (rendered) => renderPage(document, rendered, { status: error.status }))
}

export const respond = <R>(
  document: Document,
  back: string,
  effect: SettingsEffect<R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R> =>
  Effect.matchEffect(effect, { onFailure: (error) => report(document, back, error), onSuccess: Effect.succeed })
