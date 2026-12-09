import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listProjects = function listProjects(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListProjectsInWorkspace']>
): ApiEffect<typeof ApiResults.apiListProjectsInWorkspace.Type> {
  return decodeCoreReply(
    ApiResults.apiListProjectsInWorkspace,
    ctx.core.apiListProjectsInWorkspace(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const resolveProjectIdParam = function resolveProjectIdParam(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiResolveProjectIdParam']>
): ApiEffect<string> {
  return decodeCoreReply(
    ApiResults.apiResolveProjectIdParam,
    ctx.core.apiResolveProjectIdParam(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const resolveVisibleProjectIdParam = function resolveVisibleProjectIdParam(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiResolveVisibleProjectIdParam']>
): ApiEffect<string> {
  return decodeCoreReply(
    ApiResults.apiResolveVisibleProjectIdParam,
    ctx.core.apiResolveVisibleProjectIdParam(ctx.actor, ctx.workspaceId, ...args),
  )
}

export const listProjectsAcrossWorkspaces = function listProjectsAcrossWorkspaces(
  ctx: ApiServiceCtx,
  includeArchived = false,
): ApiEffect<typeof ApiResults.apiListProjects.Type> {
  return decodeCoreReply(ApiResults.apiListProjects, ctx.core.apiListProjects(ctx.actor, includeArchived))
}
export const getProject = function getProject(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetProject']>
): ApiEffect<typeof ApiResults.apiGetProject.Type> {
  return decodeCoreReply(ApiResults.apiGetProject, ctx.core.apiGetProject(ctx.actor, ctx.workspaceId, ...args))
}
export const getProjectBySlug = function getProjectBySlug(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetProjectBySlug']>
): ApiEffect<typeof ApiResults.apiGetProjectBySlug.Type> {
  return decodeCoreReply(
    ApiResults.apiGetProjectBySlug,
    ctx.core.apiGetProjectBySlug(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const createProject = function createProject(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCreateProject']>
): ApiEffect<typeof ApiResults.apiCreateProject.Type> {
  return decodeCoreReply(ApiResults.apiCreateProject, ctx.core.apiCreateProject(ctx.actor, ctx.workspaceId, ...args))
}
export const updateProject = function updateProject(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateProject']>
): ApiEffect<typeof ApiResults.apiUpdateProject.Type> {
  return decodeCoreReply(ApiResults.apiUpdateProject, ctx.core.apiUpdateProject(ctx.actor, ctx.workspaceId, ...args))
}
export const deleteProject = function deleteProject(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteProject']>
): ApiEffect<typeof ApiResults.apiDeleteProject.Type> {
  return decodeCoreReply(ApiResults.apiDeleteProject, ctx.core.apiDeleteProject(ctx.actor, ctx.workspaceId, ...args))
}
