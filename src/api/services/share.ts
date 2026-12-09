import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const createShareToken = function createShareToken(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCreateShareToken']>
): ApiEffect<typeof ApiResults.apiCreateShareToken.Type> {
  return decodeCoreReply(
    ApiResults.apiCreateShareToken,
    ctx.core.apiCreateShareToken(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const revokeShareToken = function revokeShareToken(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiRevokeShareToken']>
): ApiEffect<void> {
  return decodeCoreReply(
    ApiResults.apiRevokeShareToken,
    ctx.core.apiRevokeShareToken(ctx.actor, ctx.workspaceId, ...args),
  )
}
