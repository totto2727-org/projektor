import type { Effect } from 'effect'
import { decodeCoreReply } from 'projektor/core-client'
import type { CorePublicError } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listGroups = function listGroups(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListGroups']>
): Effect.Effect<typeof ApiResults.apiListGroups.Type, CorePublicError> {
  return decodeCoreReply(ApiResults.apiListGroups, ctx.core.apiListGroups(ctx.actor, ctx.workspaceId, ...args))
}
export const getGroup = function getGroup(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetGroup']>
): Effect.Effect<typeof ApiResults.apiGetGroup.Type, CorePublicError> {
  return decodeCoreReply(ApiResults.apiGetGroup, ctx.core.apiGetGroup(ctx.actor, ctx.workspaceId, ...args))
}
export const listMemberGroups = function listMemberGroups(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListMemberGroups']>
): Effect.Effect<typeof ApiResults.apiListMemberGroups.Type, CorePublicError> {
  return decodeCoreReply(
    ApiResults.apiListMemberGroups,
    ctx.core.apiListMemberGroups(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const createGroup = function createGroup(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCreateGroup']>
): ApiEffect<typeof ApiResults.apiCreateGroup.Type> {
  return decodeCoreReply(ApiResults.apiCreateGroup, ctx.core.apiCreateGroup(ctx.actor, ctx.workspaceId, ...args))
}
export const updateGroup = function updateGroup(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateGroup']>
): ApiEffect<typeof ApiResults.apiUpdateGroup.Type> {
  return decodeCoreReply(ApiResults.apiUpdateGroup, ctx.core.apiUpdateGroup(ctx.actor, ctx.workspaceId, ...args))
}
export const deleteGroup = function deleteGroup(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteGroup']>
): ApiEffect<typeof ApiResults.apiDeleteGroup.Type> {
  return decodeCoreReply(ApiResults.apiDeleteGroup, ctx.core.apiDeleteGroup(ctx.actor, ctx.workspaceId, ...args))
}
export const addGroupMember = function addGroupMember(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiAddGroupMember']>
): ApiEffect<typeof ApiResults.apiAddGroupMember.Type> {
  return decodeCoreReply(ApiResults.apiAddGroupMember, ctx.core.apiAddGroupMember(ctx.actor, ctx.workspaceId, ...args))
}
export const removeGroupMember = function removeGroupMember(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiRemoveGroupMember']>
): ApiEffect<typeof ApiResults.apiRemoveGroupMember.Type> {
  return decodeCoreReply(
    ApiResults.apiRemoveGroupMember,
    ctx.core.apiRemoveGroupMember(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const setGroupGrant = function setGroupGrant(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiSetGroupGrant']>
): ApiEffect<typeof ApiResults.apiSetGroupGrant.Type> {
  return decodeCoreReply(ApiResults.apiSetGroupGrant, ctx.core.apiSetGroupGrant(ctx.actor, ctx.workspaceId, ...args))
}
export const removeGroupGrant = function removeGroupGrant(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiRemoveGroupGrant']>
): ApiEffect<typeof ApiResults.apiRemoveGroupGrant.Type> {
  return decodeCoreReply(
    ApiResults.apiRemoveGroupGrant,
    ctx.core.apiRemoveGroupGrant(ctx.actor, ctx.workspaceId, ...args),
  )
}
