import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const createFeedbackSource = function createFeedbackSource(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCreateFeedbackSource']>
): ApiEffect<typeof ApiResults.apiCreateFeedbackSource.Type> {
  return decodeCoreReply(
    ApiResults.apiCreateFeedbackSource,
    ctx.core.apiCreateFeedbackSource(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const listFeedbackSources = function listFeedbackSources(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListFeedbackSources']>
): ApiEffect<typeof ApiResults.apiListFeedbackSources.Type> {
  return decodeCoreReply(
    ApiResults.apiListFeedbackSources,
    ctx.core.apiListFeedbackSources(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const getFeedbackSource = function getFeedbackSource(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetFeedbackSource']>
): ApiEffect<typeof ApiResults.apiGetFeedbackSource.Type> {
  return decodeCoreReply(
    ApiResults.apiGetFeedbackSource,
    ctx.core.apiGetFeedbackSource(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const updateFeedbackSource = function updateFeedbackSource(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateFeedbackSource']>
): ApiEffect<typeof ApiResults.apiUpdateFeedbackSource.Type> {
  return decodeCoreReply(
    ApiResults.apiUpdateFeedbackSource,
    ctx.core.apiUpdateFeedbackSource(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const rotateFeedbackSourceToken = function rotateFeedbackSourceToken(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiRotateFeedbackSourceToken']>
): ApiEffect<typeof ApiResults.apiRotateFeedbackSourceToken.Type> {
  return decodeCoreReply(
    ApiResults.apiRotateFeedbackSourceToken,
    ctx.core.apiRotateFeedbackSourceToken(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const revokeFeedbackSource = function revokeFeedbackSource(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiRevokeFeedbackSource']>
): ApiEffect<typeof ApiResults.apiRevokeFeedbackSource.Type> {
  return decodeCoreReply(
    ApiResults.apiRevokeFeedbackSource,
    ctx.core.apiRevokeFeedbackSource(ctx.actor, ctx.workspaceId, ...args),
  )
}
