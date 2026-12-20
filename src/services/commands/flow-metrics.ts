import { Effect, Schema } from 'effect'

import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { GetFlowMetricsSchema } from '#contracts/inputs/flow-metrics.ts'
import { getFlowMetrics as queryFlowMetrics } from '#services/flow-metrics.ts'
import type { FlowMetrics } from '#services/flow-metrics.ts'

import { runProjectMetricQuery } from './project-metric-query.ts'
import type { ServiceCtx } from './types.ts'

export type { Distribution } from '#services/flow-metrics.ts'

const decodeGetFlowMetrics = Schema.decodeUnknownResult(GetFlowMetricsSchema)

export const getFlowMetrics = Effect.fn('getFlowMetrics')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<FlowMetrics, unknown> {
  const input = yield* decodeEffectWith(decodeGetFlowMetrics, raw)
  return yield* runProjectMetricQuery(ctx, input, queryFlowMetrics)
})
