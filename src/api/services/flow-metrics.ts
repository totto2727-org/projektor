import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const getFlowMetrics = function getFlowMetrics(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetFlowMetrics']>
): ApiEffect<typeof ApiResults.apiGetFlowMetrics.Type> {
  return decodeCoreReply(ApiResults.apiGetFlowMetrics, ctx.core.apiGetFlowMetrics(ctx.actor, ctx.workspaceId, ...args))
}
