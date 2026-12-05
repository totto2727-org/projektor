import { Effect, Option, Schema } from 'effect'
import { HtmlServer } from 'effect/ui/html'

import { HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import { HeatmapSchema, MetricsSchema } from '#contracts/web-schemas/planning.ts'
import { coreResult } from '@/core.ts'
import { projectHref } from '@/effect-ui/projects/paths.ts'
import { dateEpochEnd, dateEpochStart, defaultRange } from '@/features/planning/helpers.ts'
import { MetricsWindowSchema } from '@/features/planning/input-schemas.ts'
import { ScopeError } from '@/server/errors.ts'

import { METRICS } from './contract.ts'
import { planningPicker, staticSsr } from './frame.ts'
import { heatmapModel, metricTables, MetricsPage } from './metrics-page.ts'
import { planningProjects, planningRead, projectTarget } from './scope.ts'

const decodeWindow = Schema.decodeEffect(
  Schema.Record(Schema.String, Schema.String).pipe(Schema.decodeTo(MetricsWindowSchema)),
)

export const metrics = Effect.gen(function* () {
  const resolved = yield* planningRead
  const { url } = resolved
  if (resolved.kind === 'picker') {
    return yield* planningPicker('Metrics', planningProjects(resolved.projects, METRICS, url))
  }
  const { selection, input } = resolved
  const { project, workspace } = selection
  const { core, request } = input
  const target = projectTarget(selection)
  const defaults = defaultRange()
  const window = yield* decodeWindow({
    ...target,
    since: url.searchParams.get('since') ?? defaults.since,
    until: url.searchParams.get('until') ?? defaults.until,
    granularity: url.searchParams.get('granularity') ?? defaults.granularity,
    heatmapMode: url.searchParams.get('heatmapMode') ?? 'claims',
    prefix: url.searchParams.get('prefix') ?? '',
  }).pipe(Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Choose valid UTC dates and metrics filters.')))
  const query = {
    projectId: project.id,
    since: dateEpochStart(window.since),
    until: dateEpochEnd(window.until),
    granularity: window.granularity,
    mode: window.heatmapMode,
    prefix: window.prefix,
  }
  const flow = coreResult(MetricsSchema, core.webFlowMetrics(request, workspace.id, query))
  const code = coreResult(HeatmapSchema, core.webCodeHeatmap(request, workspace.id, query))
  const heatmap = code.pipe(Effect.option, Effect.map(Option.map((data) => heatmapModel(data, window.heatmapMode))))
  const data = yield* Effect.all({ flow, heatmap }, { concurrency: 'unbounded' })
  const href = projectHref({ id: project.id, slug: project.slug ?? undefined, workspaceSlug: workspace.slug })
  return yield* HtmlServer.renderToHtml(
    MetricsPage,
    {
      target,
      projectName: project.name,
      projectHref: href,
      tables: metricTables(data.flow),
      heatmap: Option.getOrUndefined(data.heatmap),
      window,
    },
    staticSsr,
  )
})
