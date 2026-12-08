import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import { apiReply } from './reply.ts'
import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const postMessage = function postMessage(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiPostMessage']>
): ApiEffect<typeof ApiResults.apiPostMessage.Type> {
  return apiReply(ApiResults.apiPostMessage, ctx.core.apiPostMessage(ctx.actor, ctx.workspaceId, ...args))
}
export const listMessages = function listMessages(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListMessages']>
): ApiEffect<typeof ApiResults.apiListMessages.Type> {
  return apiReply(ApiResults.apiListMessages, ctx.core.apiListMessages(ctx.actor, ctx.workspaceId, ...args))
}
