import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listSprints = function listSprints(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListSprints']>
): ApiEffect<typeof ApiResults.apiListSprints.Type> {
  return decodeCoreReply(ApiResults.apiListSprints, ctx.core.apiListSprints(ctx.actor, ctx.workspaceId, ...args))
}
export const getSprint = function getSprint(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetSprint']>
): ApiEffect<typeof ApiResults.apiGetSprint.Type> {
  return decodeCoreReply(ApiResults.apiGetSprint, ctx.core.apiGetSprint(ctx.actor, ctx.workspaceId, ...args))
}
export const createSprint = function createSprint(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCreateSprint']>
): ApiEffect<typeof ApiResults.apiCreateSprint.Type> {
  return decodeCoreReply(ApiResults.apiCreateSprint, ctx.core.apiCreateSprint(ctx.actor, ctx.workspaceId, ...args))
}
export const updateSprint = function updateSprint(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateSprint']>
): ApiEffect<typeof ApiResults.apiUpdateSprint.Type> {
  return decodeCoreReply(ApiResults.apiUpdateSprint, ctx.core.apiUpdateSprint(ctx.actor, ctx.workspaceId, ...args))
}
export const completeSprint = function completeSprint(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCompleteSprint']>
): ApiEffect<typeof ApiResults.apiCompleteSprint.Type> {
  return decodeCoreReply(ApiResults.apiCompleteSprint, ctx.core.apiCompleteSprint(ctx.actor, ctx.workspaceId, ...args))
}
export const deleteSprint = function deleteSprint(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteSprint']>
): ApiEffect<typeof ApiResults.apiDeleteSprint.Type> {
  return decodeCoreReply(ApiResults.apiDeleteSprint, ctx.core.apiDeleteSprint(ctx.actor, ctx.workspaceId, ...args))
}
export const moveIssuesToSprint = function moveIssuesToSprint(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiMoveIssuesToSprint']>
): ApiEffect<typeof ApiResults.apiMoveIssuesToSprint.Type> {
  return decodeCoreReply(
    ApiResults.apiMoveIssuesToSprint,
    ctx.core.apiMoveIssuesToSprint(ctx.actor, ctx.workspaceId, ...args),
  )
}
