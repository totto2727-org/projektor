import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listBrokenWikiLinks = function listBrokenWikiLinks(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListBrokenWikiLinks']>
): ApiEffect<typeof ApiResults.apiListBrokenWikiLinks.Type> {
  return decodeCoreReply(
    ApiResults.apiListBrokenWikiLinks,
    ctx.core.apiListBrokenWikiLinks(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const backfillWikiLinks = function backfillWikiLinks(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiBackfillWikiLinks']>
): ApiEffect<typeof ApiResults.apiBackfillWikiLinks.Type> {
  return decodeCoreReply(
    ApiResults.apiBackfillWikiLinks,
    ctx.core.apiBackfillWikiLinks(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const purgeExpiredWikiPages = function purgeExpiredWikiPages(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiPurgeExpiredWikiPages']>
): ApiEffect<typeof ApiResults.apiPurgeExpiredWikiPages.Type> {
  return decodeCoreReply(
    ApiResults.apiPurgeExpiredWikiPages,
    ctx.core.apiPurgeExpiredWikiPages(ctx.actor, ctx.workspaceId, ...args),
  )
}

export const listWikiPages = function listWikiPages(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListWikiPages']>
): ApiEffect<typeof ApiResults.apiListWikiPages.Type> {
  return decodeCoreReply(ApiResults.apiListWikiPages, ctx.core.apiListWikiPages(ctx.actor, ctx.workspaceId, ...args))
}
export const searchWiki = function searchWiki(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiSearchWiki']>
): ApiEffect<typeof ApiResults.apiSearchWiki.Type> {
  return decodeCoreReply(ApiResults.apiSearchWiki, ctx.core.apiSearchWiki(ctx.actor, ctx.workspaceId, ...args))
}
export const getWikiPage = function getWikiPage(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetWikiPage']>
): ApiEffect<typeof ApiResults.apiGetWikiPage.Type> {
  return decodeCoreReply(ApiResults.apiGetWikiPage, ctx.core.apiGetWikiPage(ctx.actor, ctx.workspaceId, ...args))
}
export const getWikiBacklinks = function getWikiBacklinks(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetWikiBacklinks']>
): ApiEffect<typeof ApiResults.apiGetWikiBacklinks.Type> {
  return decodeCoreReply(
    ApiResults.apiGetWikiBacklinks,
    ctx.core.apiGetWikiBacklinks(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const createWikiPage = function createWikiPage(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCreateWikiPage']>
): ApiEffect<typeof ApiResults.apiCreateWikiPage.Type> {
  return decodeCoreReply(ApiResults.apiCreateWikiPage, ctx.core.apiCreateWikiPage(ctx.actor, ctx.workspaceId, ...args))
}
export const updateWikiPage = function updateWikiPage(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateWikiPage']>
): ApiEffect<typeof ApiResults.apiUpdateWikiPage.Type> {
  return decodeCoreReply(ApiResults.apiUpdateWikiPage, ctx.core.apiUpdateWikiPage(ctx.actor, ctx.workspaceId, ...args))
}
export const verifyWikiPage = function verifyWikiPage(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiVerifyWikiPage']>
): ApiEffect<typeof ApiResults.apiVerifyWikiPage.Type> {
  return decodeCoreReply(ApiResults.apiVerifyWikiPage, ctx.core.apiVerifyWikiPage(ctx.actor, ctx.workspaceId, ...args))
}
export const listStaleWikiPages = function listStaleWikiPages(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListStaleWikiPages']>
): ApiEffect<typeof ApiResults.apiListStaleWikiPages.Type> {
  return decodeCoreReply(
    ApiResults.apiListStaleWikiPages,
    ctx.core.apiListStaleWikiPages(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const patchWikiPage = function patchWikiPage(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiPatchWikiPage']>
): ApiEffect<typeof ApiResults.apiPatchWikiPage.Type> {
  return decodeCoreReply(ApiResults.apiPatchWikiPage, ctx.core.apiPatchWikiPage(ctx.actor, ctx.workspaceId, ...args))
}
export const listWikiTemplates = function listWikiTemplates(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListWikiTemplates']>
): ApiEffect<typeof ApiResults.apiListWikiTemplates.Type> {
  return decodeCoreReply(
    ApiResults.apiListWikiTemplates,
    ctx.core.apiListWikiTemplates(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const deleteWikiPage = function deleteWikiPage(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteWikiPage']>
): ApiEffect<typeof ApiResults.apiDeleteWikiPage.Type> {
  return decodeCoreReply(ApiResults.apiDeleteWikiPage, ctx.core.apiDeleteWikiPage(ctx.actor, ctx.workspaceId, ...args))
}
export const undeleteWikiPage = function undeleteWikiPage(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUndeleteWikiPage']>
): ApiEffect<typeof ApiResults.apiUndeleteWikiPage.Type> {
  return decodeCoreReply(
    ApiResults.apiUndeleteWikiPage,
    ctx.core.apiUndeleteWikiPage(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const listWikiTrash = function listWikiTrash(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListWikiTrash']>
): ApiEffect<typeof ApiResults.apiListWikiTrash.Type> {
  return decodeCoreReply(ApiResults.apiListWikiTrash, ctx.core.apiListWikiTrash(ctx.actor, ctx.workspaceId, ...args))
}
export const getWikiTree = function getWikiTree(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetWikiTree']>
): ApiEffect<typeof ApiResults.apiGetWikiTree.Type> {
  return decodeCoreReply(ApiResults.apiGetWikiTree, ctx.core.apiGetWikiTree(ctx.actor, ctx.workspaceId, ...args))
}
export const listWikiRevisions = function listWikiRevisions(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListWikiRevisions']>
): ApiEffect<typeof ApiResults.apiListWikiRevisions.Type> {
  return decodeCoreReply(
    ApiResults.apiListWikiRevisions,
    ctx.core.apiListWikiRevisions(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const getWikiRevision = function getWikiRevision(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetWikiRevision']>
): ApiEffect<typeof ApiResults.apiGetWikiRevision.Type> {
  return decodeCoreReply(
    ApiResults.apiGetWikiRevision,
    ctx.core.apiGetWikiRevision(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const getWikiRevisionDiff = function getWikiRevisionDiff(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetWikiRevisionDiff']>
): ApiEffect<typeof ApiResults.apiGetWikiRevisionDiff.Type> {
  return decodeCoreReply(
    ApiResults.apiGetWikiRevisionDiff,
    ctx.core.apiGetWikiRevisionDiff(ctx.actor, ctx.workspaceId, ...args),
  )
}
