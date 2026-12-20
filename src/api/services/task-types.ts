import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listTaskTypes = function listTaskTypes(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListTaskTypes']>
): ApiEffect<typeof ApiResults.apiListTaskTypes.Type> {
  return decodeCoreReply(ApiResults.apiListTaskTypes, ctx.core.apiListTaskTypes(ctx.actor, ctx.workspaceId, ...args))
}
export const createTaskType = function createTaskType(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCreateTaskType']>
): ApiEffect<typeof ApiResults.apiCreateTaskType.Type> {
  return decodeCoreReply(ApiResults.apiCreateTaskType, ctx.core.apiCreateTaskType(ctx.actor, ctx.workspaceId, ...args))
}
export const updateTaskType = function updateTaskType(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateTaskType']>
): ApiEffect<typeof ApiResults.apiUpdateTaskType.Type> {
  return decodeCoreReply(ApiResults.apiUpdateTaskType, ctx.core.apiUpdateTaskType(ctx.actor, ctx.workspaceId, ...args))
}
export const deleteTaskType = function deleteTaskType(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteTaskType']>
): ApiEffect<typeof ApiResults.apiDeleteTaskType.Type> {
  return decodeCoreReply(ApiResults.apiDeleteTaskType, ctx.core.apiDeleteTaskType(ctx.actor, ctx.workspaceId, ...args))
}
