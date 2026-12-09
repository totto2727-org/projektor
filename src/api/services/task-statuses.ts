import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listTaskStatuses = function listTaskStatuses(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListTaskStatuses']>
): ApiEffect<typeof ApiResults.apiListTaskStatuses.Type> {
  return decodeCoreReply(
    ApiResults.apiListTaskStatuses,
    ctx.core.apiListTaskStatuses(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const createTaskStatus = function createTaskStatus(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCreateTaskStatus']>
): ApiEffect<typeof ApiResults.apiCreateTaskStatus.Type> {
  return decodeCoreReply(
    ApiResults.apiCreateTaskStatus,
    ctx.core.apiCreateTaskStatus(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const updateTaskStatus = function updateTaskStatus(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateTaskStatus']>
): ApiEffect<typeof ApiResults.apiUpdateTaskStatus.Type> {
  return decodeCoreReply(
    ApiResults.apiUpdateTaskStatus,
    ctx.core.apiUpdateTaskStatus(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const deleteTaskStatus = function deleteTaskStatus(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteTaskStatus']>
): ApiEffect<typeof ApiResults.apiDeleteTaskStatus.Type> {
  return decodeCoreReply(
    ApiResults.apiDeleteTaskStatus,
    ctx.core.apiDeleteTaskStatus(ctx.actor, ctx.workspaceId, ...args),
  )
}
