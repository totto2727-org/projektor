import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const watchWikiPage = function watchWikiPage(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiWatchWikiPage']>
): ApiEffect<typeof ApiResults.apiWatchWikiPage.Type> {
  return decodeCoreReply(ApiResults.apiWatchWikiPage, ctx.core.apiWatchWikiPage(ctx.actor, ctx.workspaceId, ...args))
}
export const unwatchWikiPage = function unwatchWikiPage(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUnwatchWikiPage']>
): ApiEffect<typeof ApiResults.apiUnwatchWikiPage.Type> {
  return decodeCoreReply(
    ApiResults.apiUnwatchWikiPage,
    ctx.core.apiUnwatchWikiPage(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const listWikiWatches = function listWikiWatches(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListWikiWatches']>
): ApiEffect<typeof ApiResults.apiListWikiWatches.Type> {
  return decodeCoreReply(
    ApiResults.apiListWikiWatches,
    ctx.core.apiListWikiWatches(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const listWikiNotifications = function listWikiNotifications(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListWikiNotifications']>
): ApiEffect<typeof ApiResults.apiListWikiNotifications.Type> {
  return decodeCoreReply(
    ApiResults.apiListWikiNotifications,
    ctx.core.apiListWikiNotifications(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const markWikiNotificationsRead = function markWikiNotificationsRead(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiMarkWikiNotificationsRead']>
): ApiEffect<typeof ApiResults.apiMarkWikiNotificationsRead.Type> {
  return decodeCoreReply(
    ApiResults.apiMarkWikiNotificationsRead,
    ctx.core.apiMarkWikiNotificationsRead(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const listWikiChanges = function listWikiChanges(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListWikiChanges']>
): ApiEffect<typeof ApiResults.apiListWikiChanges.Type> {
  return decodeCoreReply(
    ApiResults.apiListWikiChanges,
    ctx.core.apiListWikiChanges(ctx.actor, ctx.workspaceId, ...args),
  )
}
