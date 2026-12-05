import { Schema } from 'effect'
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'

import {
  ConnectorIdentitySchema,
  CreateTokenInputSchema,
  TokenIdentitySchema,
} from '@/features/settings/input-schemas.ts'

import { groupApi } from './groups-contract.ts'

export const HTTP_SEE_OTHER = 303
export const TOKENS_PATH = '/settings/tokens'
export const CREATE_TOKEN_PATH = '/settings/tokens/create'
export const REVOKE_TOKEN_PATH = '/settings/tokens/revoke'
export const DISCONNECT_CONNECTOR_PATH = '/settings/tokens/connectors/disconnect'

export const RevokeTokenForm = TokenIdentitySchema.mapFields((fields) => ({
  ...fields,
  confirm: Schema.Literal('revoke'),
}))
export const DisconnectConnectorForm = ConnectorIdentitySchema.mapFields((fields) => ({
  ...fields,
  confirm: Schema.Literal('disconnect'),
}))

const html = Schema.String.pipe(HttpApiSchema.asText({ contentType: 'text/html' }))
const createdHtml = html.pipe(HttpApiSchema.status('Created'))
const form = HttpApiSchema.asFormUrlEncoded()
const createPayload = form(CreateTokenInputSchema)
const revokePayload = form(RevokeTokenForm)
const disconnectPayload = form(DisconnectConnectorForm)
const seeOther = HttpApiSchema.Empty(HTTP_SEE_OTHER)

export const settingsApi = HttpApi.make('ProjektorSettings').add(
  groupApi,
  HttpApiGroup.make('tokens').add(
    HttpApiEndpoint.get('list', TOKENS_PATH, { success: html }),
    HttpApiEndpoint.post('create', CREATE_TOKEN_PATH, { payload: createPayload, success: createdHtml }),
    HttpApiEndpoint.post('revoke', REVOKE_TOKEN_PATH, {
      payload: revokePayload,
      success: seeOther,
    }),
    HttpApiEndpoint.post('disconnect', DISCONNECT_CONNECTOR_PATH, {
      payload: disconnectPayload,
      success: seeOther,
    }),
  ),
)

export const workspaceUrl = (path: string, workspaceSlug: string): string =>
  `${path}?${new URLSearchParams({ workspace: workspaceSlug })}`

export const settingsUrl = (workspaceSlug: string): string => workspaceUrl(TOKENS_PATH, workspaceSlug)
