import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listConnectorGrants = function listConnectorGrants(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListConnectorGrants']>
): ApiEffect<typeof ApiResults.apiListConnectorGrants.Type> {
  return decodeCoreReply(
    ApiResults.apiListConnectorGrants,
    ctx.core.apiListConnectorGrants(ctx.actor, ctx.workspaceId, ...args),
  )
}

export const revokeConnectorGrant = function revokeConnectorGrant(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiRevokeConnectorGrant']>
): ApiEffect<typeof ApiResults.apiRevokeConnectorGrant.Type> {
  return decodeCoreReply(
    ApiResults.apiRevokeConnectorGrant,
    ctx.core.apiRevokeConnectorGrant(ctx.actor, ctx.workspaceId, ...args),
  )
}
