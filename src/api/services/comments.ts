import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listComments = function listComments(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListComments']>
): ApiEffect<typeof ApiResults.apiListComments.Type> {
  return decodeCoreReply(ApiResults.apiListComments, ctx.core.apiListComments(ctx.actor, ctx.workspaceId, ...args))
}
export const addComment = function addComment(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiAddComment']>
): ApiEffect<typeof ApiResults.apiAddComment.Type> {
  return decodeCoreReply(ApiResults.apiAddComment, ctx.core.apiAddComment(ctx.actor, ctx.workspaceId, ...args))
}
export const updateComment = function updateComment(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateComment']>
): ApiEffect<typeof ApiResults.apiUpdateComment.Type> {
  return decodeCoreReply(ApiResults.apiUpdateComment, ctx.core.apiUpdateComment(ctx.actor, ctx.workspaceId, ...args))
}
export const deleteComment = function deleteComment(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteComment']>
): ApiEffect<typeof ApiResults.apiDeleteComment.Type> {
  return decodeCoreReply(ApiResults.apiDeleteComment, ctx.core.apiDeleteComment(ctx.actor, ctx.workspaceId, ...args))
}
