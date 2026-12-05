/// <reference types="effect/ui/html/HtmlServerViteDocument" />

import { Array, Effect, Layer, String } from 'effect'
import type { HttpRouter } from 'effect/http'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { HttpApiBuilder } from 'effect/http-api'
import { HtmlServer } from 'effect/ui/html'
import type { document as viteDocument } from 'virtual:effect/ui/document'

import {
  HTTP_BAD_REQUEST,
  HTTP_CREATED,
  HTTP_FORBIDDEN,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_OK,
  HTTP_UNAUTHORIZED,
} from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { NewTokenSchema, SettingsOkSchema, SettingsTokensSchema } from '#contracts/web-schemas/settings.ts'
import { coreResult } from '@/core.ts'
import { CreateTokenInputSchema } from '@/features/settings/input-schemas.ts'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { ScopeError } from '@/server/errors.ts'
import { resolveWorkspaceFunctionContext } from '@/server/function-context.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

import { DisconnectConnectorForm, HTTP_SEE_OTHER, RevokeTokenForm, settingsApi, settingsUrl } from './contract.ts'
import { NewToken, PickWorkspace, TokenMessage, TokenSettings } from './page.ts'

type Document = typeof viteDocument
type SettingsEffect<R> = Effect.Effect<HttpServerResponse.HttpServerResponse, PageFailure, R>

const privateHeaders = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' }
const renderOptions = { includeProps: false }

const renderPage = (
  document: Document,
  page: HtmlServer.Rendered<unknown>,
  status: number = HTTP_OK,
): HttpServerResponse.HttpServerResponse => {
  if (Array.isReadonlyArrayNonEmpty(page.failures)) {
    return HttpServerResponse.text('Unable to render API token settings.', {
      status: HTTP_INTERNAL_SERVER_ERROR,
      headers: privateHeaders,
    })
  }
  return HttpServerResponse.text(document(page), { status, contentType: 'text/html', headers: privateHeaders })
}

const failureMessage = ({ status, message }: PageFailure): string => {
  if (status === HTTP_UNAUTHORIZED) {
    return 'Log in with an interactive browser session to change these settings.'
  }
  if (status === HTTP_FORBIDDEN) {
    return 'This request is not permitted for your session or workspace role.'
  }
  return status < HTTP_INTERNAL_SERVER_ERROR ? message : 'Unable to complete the settings request.'
}

const report = (document: Document, error: PageFailure): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  const message = failureMessage(error)
  return HtmlServer.renderToHtml(
    TokenMessage,
    { title: 'Settings request not completed', message },
    renderOptions,
  ).pipe(Effect.map((page) => renderPage(document, page, error.status)))
}

const listTokens = (document: Document): SettingsEffect<RequestServices> =>
  Effect.gen(function* () {
    const services = yield* RequestServices
    const scope = yield* services.scope({ requireWorkspace: true, projectHint: '' })
    const { selection } = scope
    if (selection.kind !== 'workspace') {
      const page = yield* HtmlServer.renderToHtml(PickWorkspace, { workspaces: scope.workspaces }, renderOptions)
      return renderPage(document, page)
    }
    const { workspace } = selection
    const data = yield* runBrowserCommand({ scope, workspaceSlug: workspace.slug }, ({ core, proof }) =>
      coreResult(SettingsTokensSchema, core.webSettingsTokens(proof)),
    )
    const mcpUrl = data.info?.mcpUrl
    const page = yield* HtmlServer.renderToHtml(
      TokenSettings,
      {
        workspace,
        ...(isNonEmptyText(mcpUrl) ? { mcpUrl } : {}),
        connectorsDenied: data.connectorsDenied,
        grants: data.grants,
        tokens: data.tokens,
        tokensDenied: data.tokensDenied,
      },
      renderOptions,
    )
    return renderPage(document, page)
  })

const mutationRequest = Effect.gen(function* () {
  const { request } = yield* RequestServices
  yield* checkSameOriginMutation(request)
  const [mediaType = ''] = request.headers.get('content-type')?.split(';') ?? []
  return yield* mediaType.trim().toLowerCase() === 'application/x-www-form-urlencoded'
    ? Effect.void
    : new ScopeError(HTTP_BAD_REQUEST, 'Submit the API token form from this page.')
})

const createForm = HttpServerRequest.schemaBodyUrlParams(CreateTokenInputSchema).pipe(
  Effect.mapError(
    () =>
      new ScopeError(HTTP_BAD_REQUEST, 'Enter a name and permissions, and leave expiry blank or enter 1 to 365 days.'),
  ),
)

const revokeForm = HttpServerRequest.schemaBodyUrlParams(RevokeTokenForm).pipe(
  Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Select a token and confirm its revocation.')),
)

const disconnectForm = HttpServerRequest.schemaBodyUrlParams(DisconnectConnectorForm).pipe(
  Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Select an application and confirm disconnection.')),
)

const createToken = (document: Document): SettingsEffect<HttpServerRequest.HttpServerRequest | RequestServices> =>
  Effect.gen(function* () {
    yield* mutationRequest
    const { expiry, name, scope, workspaceSlug } = yield* createForm
    const context = yield* resolveWorkspaceFunctionContext({ workspaceSlug })
    const token = yield* runBrowserCommand(context, ({ core, proof }) =>
      coreResult(
        NewTokenSchema,
        core.webCreateToken(proof, {
          name: name.trim(),
          scopes: scope === 'read' ? ['read'] : ['read', 'write'],
          ...(String.isEmpty(expiry) ? {} : { expiresInDays: Number(expiry) }),
        }),
      ),
    )
    const page = yield* HtmlServer.renderToHtml(
      NewToken,
      { workspaceSlug: context.workspaceSlug, secret: token.token },
      renderOptions,
    )
    return renderPage(document, page, HTTP_CREATED)
  })

const revokeToken = Effect.gen(function* () {
  yield* mutationRequest
  const { tokenId, workspaceSlug } = yield* revokeForm
  const context = yield* resolveWorkspaceFunctionContext({ workspaceSlug })
  yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(SettingsOkSchema, core.webRevokeToken(proof, tokenId)),
  )
  return HttpServerResponse.redirect(settingsUrl(context.workspaceSlug), {
    status: HTTP_SEE_OTHER,
    headers: privateHeaders,
  })
})

const disconnectConnector = Effect.gen(function* () {
  yield* mutationRequest
  const { connectorId, workspaceSlug } = yield* disconnectForm
  const context = yield* resolveWorkspaceFunctionContext({ workspaceSlug })
  yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(SettingsOkSchema, core.webDisconnectConnector(proof, connectorId)),
  )
  return HttpServerResponse.redirect(settingsUrl(context.workspaceSlug), {
    status: HTTP_SEE_OTHER,
    headers: privateHeaders,
  })
})

const respond = <R>(
  document: Document,
  effect: SettingsEffect<R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R> =>
  Effect.matchEffect(effect, { onFailure: (error) => report(document, error), onSuccess: Effect.succeed })

/**
 * Register the native token settings routes.
 *
 * @param {Document} document The host's Effect UI document renderer.
 * @returns {Layer.Layer} The router registration, with RequestServices supplied per request by the host.
 */
export const settingsRoutes = (
  document: Document,
): Layer.Layer<never, never, HttpRouter.HttpRouter | HttpRouter.Request<'Requires', RequestServices>> => {
  const handlers = HttpApiBuilder.group(settingsApi, 'tokens', (group) =>
    group
      .handle('list', () => respond(document, listTokens(document)))
      .handleRaw('create', () => respond(document, createToken(document)))
      .handleRaw('revoke', () => respond(document, revokeToken))
      .handleRaw('disconnect', () => respond(document, disconnectConnector)),
  )
  return HttpApiBuilder.layer(settingsApi).pipe(Layer.provide([handlers, HttpServer.layerServices]))
}
