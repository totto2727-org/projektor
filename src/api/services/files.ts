import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listAttachments = function listAttachments(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListAttachments']>
): ApiEffect<typeof ApiResults.apiListAttachments.Type> {
  return decodeCoreReply(
    ApiResults.apiListAttachments,
    ctx.core.apiListAttachments(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const createLinkAttachment = function createLinkAttachment(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCreateLinkAttachment']>
): ApiEffect<typeof ApiResults.apiCreateLinkAttachment.Type> {
  return decodeCoreReply(
    ApiResults.apiCreateLinkAttachment,
    ctx.core.apiCreateLinkAttachment(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const getAttachment = function getAttachment(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetAttachment']>
): ApiEffect<typeof ApiResults.apiGetAttachment.Type> {
  return decodeCoreReply(ApiResults.apiGetAttachment, ctx.core.apiGetAttachment(ctx.actor, ctx.workspaceId, ...args))
}
export const deleteAttachment = function deleteAttachment(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteAttachment']>
): ApiEffect<typeof ApiResults.apiDeleteAttachment.Type> {
  return decodeCoreReply(
    ApiResults.apiDeleteAttachment,
    ctx.core.apiDeleteAttachment(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const setAttachmentReviewStatus = function setAttachmentReviewStatus(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiSetAttachmentReviewStatus']>
): ApiEffect<typeof ApiResults.apiSetAttachmentReviewStatus.Type> {
  return decodeCoreReply(
    ApiResults.apiSetAttachmentReviewStatus,
    ctx.core.apiSetAttachmentReviewStatus(ctx.actor, ctx.workspaceId, ...args),
  )
}
