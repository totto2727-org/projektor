import { Effect } from 'effect'
import { flattenError } from 'zod'

import { GetCodeHeatmapSchema } from '#contracts/inputs/code-heatmap.ts'
import { getCodeHeatmap as queryCodeHeatmap } from '#services/code-heatmap.ts'
import type { CodeHeatmap } from '#services/code-heatmap.ts'

import { ValidationError } from './errors.ts'
import { runProjectMetricQuery } from './project-metric-query.ts'
import type { ServiceCtx } from './types.ts'

export type { CodeHeatmapEntry, ContentionHeatmapEntry } from '#services/code-heatmap.ts'

export const getCodeHeatmap = Effect.fn('getCodeHeatmap')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<CodeHeatmap, unknown> {
  const result = GetCodeHeatmapSchema.safeParse(raw)
  if (!result.success) {
    return yield* Effect.fail(new ValidationError(flattenError(result.error)))
  }
  return yield* runProjectMetricQuery(ctx, result.data, queryCodeHeatmap)
})
