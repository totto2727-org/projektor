import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const createLink = function createLink(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCreateLink']>
): ApiEffect<typeof ApiResults.apiCreateLink.Type> {
  return decodeCoreReply(ApiResults.apiCreateLink, ctx.core.apiCreateLink(ctx.actor, ctx.workspaceId, ...args))
}
export const deleteLink = function deleteLink(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteLink']>
): ApiEffect<typeof ApiResults.apiDeleteLink.Type> {
  return decodeCoreReply(ApiResults.apiDeleteLink, ctx.core.apiDeleteLink(ctx.actor, ctx.workspaceId, ...args))
}
export const listLinksForIssue = function listLinksForIssue(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListLinksForIssue']>
): ApiEffect<typeof ApiResults.apiListLinksForIssue.Type> {
  return decodeCoreReply(
    ApiResults.apiListLinksForIssue,
    ctx.core.apiListLinksForIssue(ctx.actor, ctx.workspaceId, ...args),
  )
}
