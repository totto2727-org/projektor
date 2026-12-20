import { Effect, Schema } from 'effect'

import { GetCodeHeatmapSchema } from '#contracts/inputs/code-heatmap.ts'
import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { getCodeHeatmap as queryCodeHeatmap } from '#services/code-heatmap.ts'
import type { CodeHeatmap } from '#services/code-heatmap.ts'

import { runProjectMetricQuery } from './project-metric-query.ts'
import type { ServiceCtx } from './types.ts'

export type { CodeHeatmapEntry, ContentionHeatmapEntry } from '#services/code-heatmap.ts'

const decodeGetCodeHeatmap = Schema.decodeUnknownResult(GetCodeHeatmapSchema)

export const getCodeHeatmap = Effect.fn('getCodeHeatmap')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<CodeHeatmap, unknown> {
  const input = yield* decodeEffectWith(decodeGetCodeHeatmap, raw)
  return yield* runProjectMetricQuery(ctx, input, queryCodeHeatmap)
})
