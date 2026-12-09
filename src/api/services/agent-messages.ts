import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const postMessage = function postMessage(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiPostMessage']>
): ApiEffect<typeof ApiResults.apiPostMessage.Type> {
  return decodeCoreReply(ApiResults.apiPostMessage, ctx.core.apiPostMessage(ctx.actor, ctx.workspaceId, ...args))
}
export const listMessages = function listMessages(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListMessages']>
): ApiEffect<typeof ApiResults.apiListMessages.Type> {
  return decodeCoreReply(ApiResults.apiListMessages, ctx.core.apiListMessages(ctx.actor, ctx.workspaceId, ...args))
}
