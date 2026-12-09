import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const registerAgent = function registerAgent(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiRegisterAgent']>
): ApiEffect<typeof ApiResults.apiRegisterAgent.Type> {
  return decodeCoreReply(ApiResults.apiRegisterAgent, ctx.core.apiRegisterAgent(ctx.actor, ctx.workspaceId, ...args))
}
export const startWork = function startWork(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiStartWork']>
): ApiEffect<typeof ApiResults.apiStartWork.Type> {
  return decodeCoreReply(ApiResults.apiStartWork, ctx.core.apiStartWork(ctx.actor, ctx.workspaceId, ...args))
}
export const heartbeatAgent = function heartbeatAgent(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiHeartbeatAgent']>
): ApiEffect<typeof ApiResults.apiHeartbeatAgent.Type> {
  return decodeCoreReply(ApiResults.apiHeartbeatAgent, ctx.core.apiHeartbeatAgent(ctx.actor, ctx.workspaceId, ...args))
}
export const endAgent = function endAgent(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiEndAgent']>
): ApiEffect<typeof ApiResults.apiEndAgent.Type> {
  return decodeCoreReply(ApiResults.apiEndAgent, ctx.core.apiEndAgent(ctx.actor, ctx.workspaceId, ...args))
}
export const finishWork = function finishWork(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiFinishWork']>
): ApiEffect<typeof ApiResults.apiFinishWork.Type> {
  return decodeCoreReply(ApiResults.apiFinishWork, ctx.core.apiFinishWork(ctx.actor, ctx.workspaceId, ...args))
}
export const listActiveAgents = function listActiveAgents(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListActiveAgents']>
): ApiEffect<typeof ApiResults.apiListActiveAgents.Type> {
  return decodeCoreReply(
    ApiResults.apiListActiveAgents,
    ctx.core.apiListActiveAgents(ctx.actor, ctx.workspaceId, ...args),
  )
}
