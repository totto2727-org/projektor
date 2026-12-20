import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listCustomFieldDefs = function listCustomFieldDefs(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListCustomFieldDefs']>
): ApiEffect<typeof ApiResults.apiListCustomFieldDefs.Type> {
  return decodeCoreReply(
    ApiResults.apiListCustomFieldDefs,
    ctx.core.apiListCustomFieldDefs(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const createCustomFieldDef = function createCustomFieldDef(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCreateCustomFieldDef']>
): ApiEffect<typeof ApiResults.apiCreateCustomFieldDef.Type> {
  return decodeCoreReply(
    ApiResults.apiCreateCustomFieldDef,
    ctx.core.apiCreateCustomFieldDef(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const updateCustomFieldDef = function updateCustomFieldDef(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateCustomFieldDef']>
): ApiEffect<typeof ApiResults.apiUpdateCustomFieldDef.Type> {
  return decodeCoreReply(
    ApiResults.apiUpdateCustomFieldDef,
    ctx.core.apiUpdateCustomFieldDef(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const deleteCustomFieldDef = function deleteCustomFieldDef(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteCustomFieldDef']>
): ApiEffect<typeof ApiResults.apiDeleteCustomFieldDef.Type> {
  return decodeCoreReply(
    ApiResults.apiDeleteCustomFieldDef,
    ctx.core.apiDeleteCustomFieldDef(ctx.actor, ctx.workspaceId, ...args),
  )
}
