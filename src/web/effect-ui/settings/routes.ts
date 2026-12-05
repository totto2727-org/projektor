import { Effect, Layer, String } from 'effect'
import type { HttpRouter } from 'effect/http'
import { HttpServer, HttpServerRequest } from 'effect/http'
import { HttpApiBuilder } from 'effect/http-api'
import { HtmlServer } from 'effect/ui/html'

import { HTTP_BAD_REQUEST, HTTP_CREATED } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { NewTokenSchema, SettingsOkSchema, SettingsTokensSchema } from '#contracts/web-schemas/settings.ts'
import { coreResult } from '@/core.ts'
import { CreateTokenInputSchema } from '@/features/settings/input-schemas.ts'
import { RequestServices } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { ScopeError } from '@/server/errors.ts'
import { resolveWorkspaceFunctionContext } from '@/server/function-context.ts'

import { DisconnectConnectorForm, RevokeTokenForm, TOKENS_PATH, settingsApi, settingsUrl } from './contract.ts'
import { mutationRequest } from './form-request.ts'
import { GROUPS_PATH } from './groups-contract.ts'
import {
  addMember,
  createGroup,
  deleteGroup,
  describeGroup,
  listGroups,
  removeGrant,
  removeMember,
  renameGroup,
  setGrant,
} from './groups-routes.ts'
import { NewToken, PickWorkspace, TokenSettings } from './page.ts'
import type { Document, SettingsEffect } from './response.ts'
import { afterMutation, renderOptions, renderPage, respond } from './response.ts'

const listTokens = (document: Document): SettingsEffect<RequestServices> =>
  Effect.gen(function* () {
    const services = yield* RequestServices
    const scope = yield* services.scope({ requireWorkspace: true, projectHint: '' })
    const { selection } = scope
    if (selection.kind !== 'workspace') {
      const page = yield* HtmlServer.renderToHtml(
        PickWorkspace,
        {
          path: TOKENS_PATH,
          title: 'API tokens',
          workspaces: scope.workspaces,
        },
        renderOptions,
      )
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
    return renderPage(document, page, { kind: 'form' })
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
    return renderPage(document, page, { status: HTTP_CREATED })
  })

const revokeToken = Effect.gen(function* () {
  yield* mutationRequest
  const { tokenId, workspaceSlug } = yield* revokeForm
  const context = yield* resolveWorkspaceFunctionContext({ workspaceSlug })
  yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(SettingsOkSchema, core.webRevokeToken(proof, tokenId)),
  )
  return afterMutation(settingsUrl(context.workspaceSlug))
})

const disconnectConnector = Effect.gen(function* () {
  yield* mutationRequest
  const { connectorId, workspaceSlug } = yield* disconnectForm
  const context = yield* resolveWorkspaceFunctionContext({ workspaceSlug })
  yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(SettingsOkSchema, core.webDisconnectConnector(proof, connectorId)),
  )
  return afterMutation(settingsUrl(context.workspaceSlug))
})

/**
 * Register the native settings routes.
 *
 * @param {Document} document The host's Effect UI document renderer.
 * @returns {Layer.Layer} The router registration, with RequestServices supplied per request by the host.
 */
export const settingsRoutes = (
  document: Document,
): Layer.Layer<never, never, HttpRouter.HttpRouter | HttpRouter.Request<'Requires', RequestServices>> => {
  const tokens = HttpApiBuilder.group(settingsApi, 'tokens', (group) =>
    group
      .handle('list', () => respond(document, TOKENS_PATH, listTokens(document)))
      .handleRaw('create', () => respond(document, TOKENS_PATH, createToken(document)))
      .handleRaw('revoke', () => respond(document, TOKENS_PATH, revokeToken))
      .handleRaw('disconnect', () => respond(document, TOKENS_PATH, disconnectConnector)),
  )
  const groups = HttpApiBuilder.group(settingsApi, 'groups', (group) =>
    group
      .handle('listGroups', () => respond(document, GROUPS_PATH, listGroups(document)))
      .handleRaw('createGroup', () => respond(document, GROUPS_PATH, createGroup))
      .handleRaw('renameGroup', () => respond(document, GROUPS_PATH, renameGroup))
      .handleRaw('describeGroup', () => respond(document, GROUPS_PATH, describeGroup))
      .handleRaw('deleteGroup', () => respond(document, GROUPS_PATH, deleteGroup))
      .handleRaw('addMember', () => respond(document, GROUPS_PATH, addMember))
      .handleRaw('removeMember', () => respond(document, GROUPS_PATH, removeMember))
      .handleRaw('setGrant', () => respond(document, GROUPS_PATH, setGrant))
      .handleRaw('removeGrant', () => respond(document, GROUPS_PATH, removeGrant)),
  )
  return HttpApiBuilder.layer(settingsApi).pipe(Layer.provide([tokens, groups, HttpServer.layerServices]))
}
