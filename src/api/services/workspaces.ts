import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listWorkspaces = function listWorkspaces(
  ctx: ApiServiceCtx,
): ApiEffect<typeof ApiResults.apiListWorkspaces.Type> {
  return decodeCoreReply(ApiResults.apiListWorkspaces, ctx.core.apiListWorkspaces(ctx.actor))
}
export const createWorkspace = function createWorkspace(
  ctx: ApiServiceCtx,
  input: unknown,
): ApiEffect<typeof ApiResults.apiCreateWorkspace.Type> {
  return decodeCoreReply(ApiResults.apiCreateWorkspace, ctx.core.apiCreateWorkspace(ctx.actor, input))
}
export const getWorkspaceWithMembers = function getWorkspaceWithMembers(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetWorkspaceWithMembers']>
): ApiEffect<typeof ApiResults.apiGetWorkspaceWithMembers.Type> {
  return decodeCoreReply(
    ApiResults.apiGetWorkspaceWithMembers,
    ctx.core.apiGetWorkspaceWithMembers(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const updateWorkspace = function updateWorkspace(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateWorkspace']>
): ApiEffect<typeof ApiResults.apiUpdateWorkspace.Type> {
  return decodeCoreReply(
    ApiResults.apiUpdateWorkspace,
    ctx.core.apiUpdateWorkspace(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const inviteMember = function inviteMember(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiInviteMember']>
): ApiEffect<typeof ApiResults.apiInviteMember.Type> {
  return decodeCoreReply(ApiResults.apiInviteMember, ctx.core.apiInviteMember(ctx.actor, ctx.workspaceId, ...args))
}
export const removeMember = function removeMember(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiRemoveMember']>
): ApiEffect<typeof ApiResults.apiRemoveMember.Type> {
  return decodeCoreReply(ApiResults.apiRemoveMember, ctx.core.apiRemoveMember(ctx.actor, ctx.workspaceId, ...args))
}
export const updateMemberRole = function updateMemberRole(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateMemberRole']>
): ApiEffect<typeof ApiResults.apiUpdateMemberRole.Type> {
  return decodeCoreReply(
    ApiResults.apiUpdateMemberRole,
    ctx.core.apiUpdateMemberRole(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const createToken = function createToken(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCreateToken']>
): ApiEffect<typeof ApiResults.apiCreateToken.Type> {
  return decodeCoreReply(ApiResults.apiCreateToken, ctx.core.apiCreateToken(ctx.actor, ctx.workspaceId, ...args))
}
export const revokeToken = function revokeToken(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiRevokeToken']>
): ApiEffect<typeof ApiResults.apiRevokeToken.Type> {
  return decodeCoreReply(ApiResults.apiRevokeToken, ctx.core.apiRevokeToken(ctx.actor, ctx.workspaceId, ...args))
}
export const listTokens = function listTokens(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListTokens']>
): ApiEffect<typeof ApiResults.apiListTokens.Type> {
  return decodeCoreReply(ApiResults.apiListTokens, ctx.core.apiListTokens(ctx.actor, ctx.workspaceId, ...args))
}
export const deleteWorkspace = function deleteWorkspace(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteWorkspace']>
): ApiEffect<typeof ApiResults.apiDeleteWorkspace.Type> {
  return decodeCoreReply(
    ApiResults.apiDeleteWorkspace,
    ctx.core.apiDeleteWorkspace(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const getWorkspaceMcpInfo = function getWorkspaceMcpInfo(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetWorkspaceMcpInfo']>
): ApiEffect<typeof ApiResults.apiGetWorkspaceMcpInfo.Type> {
  return decodeCoreReply(
    ApiResults.apiGetWorkspaceMcpInfo,
    ctx.core.apiGetWorkspaceMcpInfo(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const getWorkspaceBrand = function getWorkspaceBrand(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetWorkspaceBrand']>
): ApiEffect<typeof ApiResults.apiGetWorkspaceBrand.Type> {
  return decodeCoreReply(
    ApiResults.apiGetWorkspaceBrand,
    ctx.core.apiGetWorkspaceBrand(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const updateWorkspaceBrand = function updateWorkspaceBrand(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateWorkspaceBrand']>
): ApiEffect<typeof ApiResults.apiUpdateWorkspaceBrand.Type> {
  return decodeCoreReply(
    ApiResults.apiUpdateWorkspaceBrand,
    ctx.core.apiUpdateWorkspaceBrand(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const deleteWorkspaceLogo = function deleteWorkspaceLogo(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteWorkspaceLogo']>
): ApiEffect<typeof ApiResults.apiDeleteWorkspaceLogo.Type> {
  return decodeCoreReply(
    ApiResults.apiDeleteWorkspaceLogo,
    ctx.core.apiDeleteWorkspaceLogo(ctx.actor, ctx.workspaceId, ...args),
  )
}
