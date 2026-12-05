import { flattenError } from 'zod'

import { GetFlowMetricsSchema } from '#contracts/inputs/flow-metrics.ts'
import { getFlowMetrics as queryFlowMetrics } from '#services/flow-metrics.ts'
import type { FlowMetrics } from '#services/flow-metrics.ts'

import { ValidationError } from './errors.ts'
import { runProjectMetricQuery } from './project-metric-query.ts'
import type { ServiceCtx } from './types.ts'

export type { Distribution } from '#services/flow-metrics.ts'

export const getFlowMetrics = async function getFlowMetrics(ctx: ServiceCtx, raw: unknown): Promise<FlowMetrics> {
  const result = GetFlowMetricsSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(flattenError(result.error))
  }
  return runProjectMetricQuery(ctx, result.data, queryFlowMetrics)
}
