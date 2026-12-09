import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CoreRpcShape } from '#core/contract.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiOperationArgs, ApiServiceCtx } from './types.ts'

export const listFeedback = function listFeedback(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiListFeedback']>
): ApiEffect<typeof ApiResults.apiListFeedback.Type> {
  return decodeCoreReply(ApiResults.apiListFeedback, ctx.core.apiListFeedback(ctx.actor, ctx.workspaceId, ...args))
}
export const updateFeedbackStatus = function updateFeedbackStatus(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiUpdateFeedbackStatus']>
): ApiEffect<typeof ApiResults.apiUpdateFeedbackStatus.Type> {
  return decodeCoreReply(
    ApiResults.apiUpdateFeedbackStatus,
    ctx.core.apiUpdateFeedbackStatus(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const convertFeedbackToIssue = function convertFeedbackToIssue(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiConvertFeedbackToIssue']>
): ApiEffect<typeof ApiResults.apiConvertFeedbackToIssue.Type> {
  return decodeCoreReply(
    ApiResults.apiConvertFeedbackToIssue,
    ctx.core.apiConvertFeedbackToIssue(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const bulkMarkReviewed = function bulkMarkReviewed(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiBulkMarkReviewed']>
): ApiEffect<typeof ApiResults.apiBulkMarkReviewed.Type> {
  return decodeCoreReply(
    ApiResults.apiBulkMarkReviewed,
    ctx.core.apiBulkMarkReviewed(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const bulkConvertToIssue = function bulkConvertToIssue(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiBulkConvertToIssue']>
): ApiEffect<typeof ApiResults.apiBulkConvertToIssue.Type> {
  return decodeCoreReply(
    ApiResults.apiBulkConvertToIssue,
    ctx.core.apiBulkConvertToIssue(ctx.actor, ctx.workspaceId, ...args),
  )
}
export const getFeedbackSummary = function getFeedbackSummary(
  ctx: ApiServiceCtx,
  ...args: ApiOperationArgs<CoreRpcShape['apiGetFeedbackSummary']>
): ApiEffect<typeof ApiResults.apiGetFeedbackSummary.Type> {
  return decodeCoreReply(
    ApiResults.apiGetFeedbackSummary,
    ctx.core.apiGetFeedbackSummary(ctx.actor, ctx.workspaceId, ...args),
  )
}
