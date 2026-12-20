import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listProjectActivity = function listProjectActivity(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListProjectActivity']>
): ApiEffect<typeof ApiResults.apiListProjectActivity.Type> {
  return decodeCoreReply(
    ApiResults.apiListProjectActivity,
    ctx.core.apiListProjectActivity(ctx.actor, ctx.workspaceId, ...args),
  )
}
