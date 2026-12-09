import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const claimIssue = function claimIssue(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiClaimIssue']>
): ApiEffect<typeof ApiResults.apiClaimIssue.Type> {
  return decodeCoreReply(ApiResults.apiClaimIssue, ctx.core.apiClaimIssue(ctx.actor, ctx.workspaceId, ...args))
}
export const releaseIssue = function releaseIssue(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiReleaseIssue']>
): ApiEffect<typeof ApiResults.apiReleaseIssue.Type> {
  return decodeCoreReply(ApiResults.apiReleaseIssue, ctx.core.apiReleaseIssue(ctx.actor, ctx.workspaceId, ...args))
}
export const listIssueLeases = function listIssueLeases(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListIssueLeases']>
): ApiEffect<typeof ApiResults.apiListIssueLeases.Type> {
  return decodeCoreReply(
    ApiResults.apiListIssueLeases,
    ctx.core.apiListIssueLeases(ctx.actor, ctx.workspaceId, ...args),
  )
}
