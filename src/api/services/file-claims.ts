import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const claimFiles = function claimFiles(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiClaimFiles']>
): ApiEffect<typeof ApiResults.apiClaimFiles.Type> {
  return decodeCoreReply(ApiResults.apiClaimFiles, ctx.core.apiClaimFiles(ctx.actor, ctx.workspaceId, ...args))
}
export const releaseFiles = function releaseFiles(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiReleaseFiles']>
): ApiEffect<typeof ApiResults.apiReleaseFiles.Type> {
  return decodeCoreReply(ApiResults.apiReleaseFiles, ctx.core.apiReleaseFiles(ctx.actor, ctx.workspaceId, ...args))
}
export const listFileClaims = function listFileClaims(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListFileClaims']>
): ApiEffect<typeof ApiResults.apiListFileClaims.Type> {
  return decodeCoreReply(ApiResults.apiListFileClaims, ctx.core.apiListFileClaims(ctx.actor, ctx.workspaceId, ...args))
}
