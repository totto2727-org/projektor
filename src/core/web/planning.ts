import type { Types } from 'effect'
import { Effect, Schema } from 'effect'

import * as sprints from '#commands/sprints.ts'
import { HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import type { CorePlatformServices } from '#contracts/runtime-platform.ts'
import { SECONDS_PER_DAY } from '#contracts/time.ts'
import { requireDataProject } from '#contracts/web-data.ts'
import { MAX_HEATMAP_PREFIX_LENGTH, MAX_METRICS_DAYS } from '#contracts/web-limits.ts'
import { HeatmapSchema, MetricsSchema } from '#contracts/web-schemas/planning.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { getCodeHeatmap } from '#services/code-heatmap.ts'
import { getFlowMetrics } from '#services/flow-metrics.ts'

import { publicWebFailure } from './authentication.ts'
import { CommandIdSchema, CommandOkSchema } from './command-contract.ts'
import type { BrowserCommand } from './command-contract.ts'
import { browserCommand, browserEffectCommand } from './command.ts'
import { webRead } from './issue-operations.ts'
import type { WebRequest } from './scope.ts'

interface PlanningHandlers<R> {
  webFlowMetrics: (
    request: WebRequest,
    workspaceId: string,
    input: MetricsQuery,
  ) => Effect.Effect<string, never, R | CorePlatformServices>
  webCodeHeatmap: (
    request: WebRequest,
    workspaceId: string,
    input: MetricsQuery,
  ) => Effect.Effect<string, never, R | CorePlatformServices>
  webCreateSprint: (proof: BrowserCommand, input: unknown) => Effect.Effect<string, never, R | CorePlatformServices>
  webDeleteSprint: (proof: BrowserCommand, id: string) => Effect.Effect<string, never, R | CorePlatformServices>
  webMoveSprintIssues: (proof: BrowserCommand, input: unknown) => Effect.Effect<string, never, R | CorePlatformServices>
}

const MAX_METRICS_PROJECT_ID_LENGTH = 200

const metricsQueryFields = {
  projectId: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_METRICS_PROJECT_ID_LENGTH)),
  since: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 253_402_300_799 })),
  until: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 253_402_300_799 })),
  granularity: Schema.Literals(['day', 'week']),
  mode: Schema.Literals(['claims', 'contention']),
  prefix: Schema.String.check(Schema.isMaxLength(MAX_HEATMAP_PREFIX_LENGTH)),
}

export const MetricsQuerySchema = Schema.Struct(metricsQueryFields).check(
  Schema.makeFilter(
    (query) => query.since <= query.until && query.until - query.since < MAX_METRICS_DAYS * SECONDS_PER_DAY,
  ),
)
export type MetricsQuery = typeof MetricsQuerySchema.Type

const decodeMetricsQuery = Schema.decodeEffect(MetricsQuerySchema)

const moveSprintIssuesResultFields = { ok: Schema.Boolean, count: Schema.Number }

export const makePlanningHandlers = <R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Types.Simplify<PlanningHandlers<R>> => ({
  webFlowMetrics: (request: WebRequest, workspaceId: string, input: MetricsQuery) =>
    Effect.flatMap(envSource, (env) =>
      coreReply(
        'webFlowMetrics',
        MetricsSchema,
        webRead(env, { request, workspaceId, projectId: input.projectId }, (scope) =>
          Effect.gen(function* () {
            const query = yield* decodeMetricsQuery(input).pipe(
              Effect.mapError(() =>
                coreFailure(HTTP_BAD_REQUEST, `Choose a valid metrics range of at most ${MAX_METRICS_DAYS} days.`),
              ),
            )
            yield* Effect.try({
              catch: publicWebFailure,
              try: () => requireDataProject(scope, query.projectId, workspaceId),
            })
            return yield* getFlowMetrics(env.DB, workspaceId, query)
          }),
        ),
      ),
    ),
  webCodeHeatmap: (request: WebRequest, workspaceId: string, input: MetricsQuery) =>
    Effect.flatMap(envSource, (env) =>
      coreReply(
        'webCodeHeatmap',
        HeatmapSchema,
        webRead(env, { request, workspaceId, projectId: input.projectId }, (scope) =>
          Effect.gen(function* () {
            const query = yield* decodeMetricsQuery(input).pipe(
              Effect.mapError(() =>
                coreFailure(HTTP_BAD_REQUEST, `Choose a valid metrics range of at most ${MAX_METRICS_DAYS} days.`),
              ),
            )
            yield* Effect.try({
              catch: publicWebFailure,
              try: () => requireDataProject(scope, query.projectId, workspaceId),
            })
            return yield* getCodeHeatmap(env.DB, workspaceId, query)
          }),
        ),
      ),
    ),
  webCreateSprint: (proof: BrowserCommand, input: unknown) =>
    Effect.flatMap(envSource, (env) =>
      coreReply(
        'webCreateSprint',
        CommandIdSchema,
        browserEffectCommand(env, proof, (ctx) => sprints.createSprint(ctx, input)),
      ),
    ),
  webDeleteSprint: (proof: BrowserCommand, id: string) =>
    Effect.flatMap(envSource, (env) =>
      coreReply(
        'webDeleteSprint',
        CommandOkSchema,
        browserCommand(env, proof, async (ctx) => sprints.deleteSprint(ctx, id)),
      ),
    ),
  webMoveSprintIssues: (proof: BrowserCommand, input: unknown) =>
    Effect.flatMap(envSource, (env) =>
      coreReply(
        'webMoveSprintIssues',
        Schema.Struct(moveSprintIssuesResultFields),
        browserCommand(env, proof, async (ctx) => sprints.moveIssuesToSprint(ctx, input)),
      ),
    ),
})
