import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiServiceCtx } from './types.ts'

export const getWorkflow = function getWorkflow(
  ctx: Pick<ApiServiceCtx, 'core' | 'actor'>,
  input?: unknown,
): ApiEffect<typeof ApiResults.apiGetWorkflow.Type> {
  return decodeCoreReply(ApiResults.apiGetWorkflow, ctx.core.apiGetWorkflow(ctx.actor, input))
}
