import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import { apiReply } from './reply.ts'
import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listWorkspaces = function listWorkspaces(
  ctx: ApiServiceCtx,
): ApiEffect<typeof ApiResults.apiListWorkspaces.Type> {
  return apiReply(ApiResults.apiListWorkspaces, ctx.core.apiListWorkspaces(ctx.actor))
}
export const createWorkspace = function createWorkspace(
  ctx: ApiServiceCtx,
  input: unknown,
): ApiEffect<typeof ApiResults.apiCreateWorkspace.Type> {
  return apiReply(ApiResults.apiCreateWorkspace, ctx.core.apiCreateWorkspace(ctx.actor, input))
}
export const getWorkspaceWithMembers = function getWorkspaceWithMembers(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetWorkspaceWithMembers']>
): ApiEffect<typeof ApiResults.apiGetWorkspaceWithMembers.Type> {
  return apiReply(
    ApiResults.apiGetWorkspaceWithMembers,
    ctx.core.apiGetWorkspaceWithMembers(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const updateWorkspace = function updateWorkspace(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateWorkspace']>
): ApiEffect<typeof ApiResults.apiUpdateWorkspace.Type> {
  return apiReply(ApiResults.apiUpdateWorkspace, ctx.core.apiUpdateWorkspace(ctx.actor, ctx.workspaceId, ...args))
}
export const inviteMember = function inviteMember(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiInviteMember']>
): ApiEffect<typeof ApiResults.apiInviteMember.Type> {
  return apiReply(ApiResults.apiInviteMember, ctx.core.apiInviteMember(ctx.actor, ctx.workspaceId, ...args))
}
export const removeMember = function removeMember(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiRemoveMember']>
): ApiEffect<typeof ApiResults.apiRemoveMember.Type> {
  return apiReply(ApiResults.apiRemoveMember, ctx.core.apiRemoveMember(ctx.actor, ctx.workspaceId, ...args))
}
export const updateMemberRole = function updateMemberRole(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateMemberRole']>
): ApiEffect<typeof ApiResults.apiUpdateMemberRole.Type> {
  return apiReply(ApiResults.apiUpdateMemberRole, ctx.core.apiUpdateMemberRole(ctx.actor, ctx.workspaceId, ...args))
}
export const createToken = function createToken(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCreateToken']>
): ApiEffect<typeof ApiResults.apiCreateToken.Type> {
  return apiReply(ApiResults.apiCreateToken, ctx.core.apiCreateToken(ctx.actor, ctx.workspaceId, ...args))
}
export const revokeToken = function revokeToken(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiRevokeToken']>
): ApiEffect<typeof ApiResults.apiRevokeToken.Type> {
  return apiReply(ApiResults.apiRevokeToken, ctx.core.apiRevokeToken(ctx.actor, ctx.workspaceId, ...args))
}
export const listTokens = function listTokens(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListTokens']>
): ApiEffect<typeof ApiResults.apiListTokens.Type> {
  return apiReply(ApiResults.apiListTokens, ctx.core.apiListTokens(ctx.actor, ctx.workspaceId, ...args))
}
export const deleteWorkspace = function deleteWorkspace(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteWorkspace']>
): ApiEffect<typeof ApiResults.apiDeleteWorkspace.Type> {
  return apiReply(ApiResults.apiDeleteWorkspace, ctx.core.apiDeleteWorkspace(ctx.actor, ctx.workspaceId, ...args))
}
export const getWorkspaceMcpInfo = function getWorkspaceMcpInfo(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetWorkspaceMcpInfo']>
): ApiEffect<typeof ApiResults.apiGetWorkspaceMcpInfo.Type> {
  return apiReply(
    ApiResults.apiGetWorkspaceMcpInfo,
    ctx.core.apiGetWorkspaceMcpInfo(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const getWorkspaceBrand = function getWorkspaceBrand(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetWorkspaceBrand']>
): ApiEffect<typeof ApiResults.apiGetWorkspaceBrand.Type> {
  return apiReply(ApiResults.apiGetWorkspaceBrand, ctx.core.apiGetWorkspaceBrand(ctx.actor, ctx.workspaceId, ...args))
}
export const updateWorkspaceBrand = function updateWorkspaceBrand(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateWorkspaceBrand']>
): ApiEffect<typeof ApiResults.apiUpdateWorkspaceBrand.Type> {
  return apiReply(
    ApiResults.apiUpdateWorkspaceBrand,
    ctx.core.apiUpdateWorkspaceBrand(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const deleteWorkspaceLogo = function deleteWorkspaceLogo(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteWorkspaceLogo']>
): ApiEffect<typeof ApiResults.apiDeleteWorkspaceLogo.Type> {
  return apiReply(
    ApiResults.apiDeleteWorkspaceLogo,
    ctx.core.apiDeleteWorkspaceLogo(ctx.actor, ctx.workspaceId, ...args),
  )
}
