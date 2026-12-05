import { Schema } from 'effect'
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'

import { CreateTokenInputSchema, TokenIdentitySchema } from '@/features/settings/input-schemas.ts'

export const HTTP_SEE_OTHER = 303
export const TOKENS_PATH = '/settings/tokens'
export const CREATE_TOKEN_PATH = '/settings/tokens/create'
export const REVOKE_TOKEN_PATH = '/settings/tokens/revoke'

export const RevokeTokenForm = TokenIdentitySchema.mapFields((fields) => ({
  ...fields,
  confirm: Schema.Literal('revoke'),
}))

const html = Schema.String.pipe(HttpApiSchema.asText({ contentType: 'text/html' }))
const createdHtml = html.pipe(HttpApiSchema.status('Created'))
const form = HttpApiSchema.asFormUrlEncoded()
const createPayload = form(CreateTokenInputSchema)
const revokePayload = form(RevokeTokenForm)
const seeOther = HttpApiSchema.Empty(HTTP_SEE_OTHER)

export const settingsApi = HttpApi.make('ProjektorTokenSettings').add(
  HttpApiGroup.make('tokens').add(
    HttpApiEndpoint.get('list', TOKENS_PATH, { success: html }),
    HttpApiEndpoint.post('create', CREATE_TOKEN_PATH, { payload: createPayload, success: createdHtml }),
    HttpApiEndpoint.post('revoke', REVOKE_TOKEN_PATH, {
      payload: revokePayload,
      success: seeOther,
    }),
  ),
)

export const settingsUrl = (workspaceSlug: string): string =>
  `${TOKENS_PATH}?${new URLSearchParams({ workspace: workspaceSlug })}`
