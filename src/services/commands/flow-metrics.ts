import { Effect } from 'effect'
import { flattenError } from 'zod'

import { GetFlowMetricsSchema } from '#contracts/inputs/flow-metrics.ts'
import { getFlowMetrics as queryFlowMetrics } from '#services/flow-metrics.ts'
import type { FlowMetrics } from '#services/flow-metrics.ts'

import { ValidationError } from './errors.ts'
import { runProjectMetricQuery } from './project-metric-query.ts'
import type { ServiceCtx } from './types.ts'

export type { Distribution } from '#services/flow-metrics.ts'

export const getFlowMetrics = Effect.fn('getFlowMetrics')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<FlowMetrics, unknown> {
  const result = GetFlowMetricsSchema.safeParse(raw)
  if (!result.success) {
    return yield* Effect.fail(new ValidationError(flattenError(result.error)))
  }
  return yield* runProjectMetricQuery(ctx, result.data, queryFlowMetrics)
})
