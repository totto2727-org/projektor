import { decodeCoreReply } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'

import type { ApiEffect } from './reply.ts'
import type { ApiServiceCtx } from './types.ts'

export const listPlaybooks = function listPlaybooks(
  ctx: Pick<ApiServiceCtx, 'core' | 'actor'>,
): ApiEffect<typeof ApiResults.apiListPlaybooks.Type> {
  return decodeCoreReply(ApiResults.apiListPlaybooks, ctx.core.apiListPlaybooks(ctx.actor))
}

export const getPlaybook = function getPlaybook(
  ctx: Pick<ApiServiceCtx, 'core' | 'actor'>,
  name: string,
): ApiEffect<typeof ApiResults.apiGetPlaybook.Type> {
  return decodeCoreReply(ApiResults.apiGetPlaybook, ctx.core.apiGetPlaybook(ctx.actor, name))
}
