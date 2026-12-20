import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listIssues = function listIssues(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListIssues']>
): ApiEffect<typeof ApiResults.apiListIssues.Type> {
  return decodeCoreReply(ApiResults.apiListIssues, ctx.core.apiListIssues(ctx.actor, ctx.workspaceId, ...args))
}
export const resolveIssueIdParam = function resolveIssueIdParam(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiResolveIssueIdParam']>
): ApiEffect<string> {
  return decodeCoreReply(
    ApiResults.apiResolveIssueIdParam,
    ctx.core.apiResolveIssueIdParam(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const getIssue = function getIssue(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetIssue']>
): ApiEffect<typeof ApiResults.apiGetIssue.Type> {
  return decodeCoreReply(ApiResults.apiGetIssue, ctx.core.apiGetIssue(ctx.actor, ctx.workspaceId, ...args))
}
export const getIssuesBatch = function getIssuesBatch(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetIssuesBatch']>
): ApiEffect<typeof ApiResults.apiGetIssuesBatch.Type> {
  return decodeCoreReply(ApiResults.apiGetIssuesBatch, ctx.core.apiGetIssuesBatch(ctx.actor, ctx.workspaceId, ...args))
}
export const createIssue = function createIssue(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiCreateIssue']>
): ApiEffect<typeof ApiResults.apiCreateIssue.Type> {
  return decodeCoreReply(ApiResults.apiCreateIssue, ctx.core.apiCreateIssue(ctx.actor, ctx.workspaceId, ...args))
}
export const updateIssue = function updateIssue(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateIssue']>
): ApiEffect<typeof ApiResults.apiUpdateIssue.Type> {
  return decodeCoreReply(ApiResults.apiUpdateIssue, ctx.core.apiUpdateIssue(ctx.actor, ctx.workspaceId, ...args))
}
export const deleteIssue = function deleteIssue(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiDeleteIssue']>
): ApiEffect<typeof ApiResults.apiDeleteIssue.Type> {
  return decodeCoreReply(ApiResults.apiDeleteIssue, ctx.core.apiDeleteIssue(ctx.actor, ctx.workspaceId, ...args))
}
export const getPrioritizedIssues = function getPrioritizedIssues(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetPrioritizedIssues']>
): ApiEffect<typeof ApiResults.apiGetPrioritizedIssues.Type> {
  return decodeCoreReply(
    ApiResults.apiGetPrioritizedIssues,
    ctx.core.apiGetPrioritizedIssues(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const searchIssues = function searchIssues(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiSearchIssues']>
): ApiEffect<typeof ApiResults.apiSearchIssues.Type> {
  return decodeCoreReply(ApiResults.apiSearchIssues, ctx.core.apiSearchIssues(ctx.actor, ctx.workspaceId, ...args))
}
