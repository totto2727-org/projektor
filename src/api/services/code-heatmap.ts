import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const getCodeHeatmap = function getCodeHeatmap(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetCodeHeatmap']>
): ApiEffect<typeof ApiResults.apiGetCodeHeatmap.Type> {
  return decodeCoreReply(ApiResults.apiGetCodeHeatmap, ctx.core.apiGetCodeHeatmap(ctx.actor, ctx.workspaceId, ...args))
}
