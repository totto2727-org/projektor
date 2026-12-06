import { String, Predicate, Effect, Schema, Option, Result } from 'effect'
import type { Types } from 'effect'

import * as sources from '#commands/feedback-sources.ts'
import * as commands from '#commands/feedback.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { ScopeError } from '#contracts/errors.ts'
import { HTTP_FORBIDDEN, HTTP_BAD_REQUEST, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import type { CorePlatformServices } from '#contracts/runtime-platform.ts'
import { checkedPageRead, requireDataProject, requireDataWorkspace } from '#contracts/web-data.ts'
import {
  FeedbackIndexSchema,
  FeedbackDetailSchema,
  StatusFields,
  CreatedSource,
  Converted,
  Ok,
} from '#contracts/web-schemas/feedback.ts'
import type { CoreReply } from '#core/contract.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import * as queries from '#services/feedback.ts'

import { loadBrowserScope, publicWebFailure } from './authentication.ts'
import type { BrowserCommand } from './command-contract.ts'
import { browserEffectCommand } from './command.ts'
import { webRead } from './issue-operations.ts'
import type { WebRequest } from './scope.ts'

type FeedbackCommand<R, Args extends unknown[] = []> = (
  proof: BrowserCommand,
  ...args: Args
) => CoreReply<R | CorePlatformServices>
interface FeedbackHandlers<R> {
  webFeedbackIndex: (request: WebRequest, workspaceId: string, projectId: string) => CoreReply<R | CorePlatformServices>
  webFeedbackDetail: (input: FeedbackDetailInput) => CoreReply<R | CorePlatformServices>
  webCreateFeedbackSource: FeedbackCommand<R, [input: unknown]>
  webUpdateFeedbackSource: FeedbackCommand<R, [input: unknown]>
  webRotateFeedbackSourceToken: FeedbackCommand<R, [input: unknown]>
  webRevokeFeedbackSource: FeedbackCommand<R, [input: unknown]>
  webUpdateFeedbackStatus: FeedbackCommand<R, [input: unknown]>
  webConvertFeedback: FeedbackCommand<R, [input: unknown]>
  webBulkReviewFeedback: FeedbackCommand<R, [input: unknown]>
  webBulkConvertFeedback: FeedbackCommand<R, [input: unknown]>
}

const decodeFeedbackStatusQuery = Schema.decodeEffect(Schema.String.pipe(Schema.decodeTo(StatusFields.fields.status)))

const admin = function admin(role: string): void {
  if (role !== 'owner' && role !== 'admin') {
    throw new ScopeError(HTTP_FORBIDDEN, 'Insufficient permissions')
  }
}
type SummaryQueryError = Effect.Error<ReturnType<typeof queries.readFeedbackSummary>>
const loadSources = function loadSources(
  env: CoreEnvironment,
  workspaceId: string,
  projectId: string,
): Effect.Effect<sources.FeedbackSourceView[], unknown> {
  return queries
    .listFeedbackSources(env.DB, workspaceId, { projectId })
    .pipe(
      Effect.flatMap((rows) =>
        Effect.try({ catch: publicWebFailure, try: () => rows.map((row) => sources.feedbackSourceView(row)) }),
      ),
    )
}
const loadSummaries = function loadSummaries(
  env: CoreEnvironment,
  workspaceId: string,
  projectId: string,
): Effect.Effect<commands.FeedbackSourceSummary[], SummaryQueryError> {
  return queries.readFeedbackSummary(env.DB, workspaceId, { projectId }).pipe(Effect.map(commands.feedbackSummaryView))
}

interface FeedbackDetailInput {
  request: WebRequest
  sourceId: string
  status: string
  workspaceId?: string
}

const readFeedbackDetail = function readFeedbackDetail(
  env: CoreEnvironment,
  { request, sourceId, status, workspaceId }: FeedbackDetailInput,
): Effect.Effect<unknown, unknown, CorePlatformServices> {
  return Effect.gen(function* () {
    const scope = yield* loadBrowserScope(env, request, { workspaceHint: '', projectHint: '' })
    const feedbackStatus = yield* decodeFeedbackStatusQuery(status).pipe(
      Effect.mapError(() => coreFailure(HTTP_BAD_REQUEST, 'Invalid feedback status.')),
    )
    const candidates =
      Predicate.isNotNullish(workspaceId) && String.isNonEmpty(workspaceId)
        ? scope.workspaces.filter((workspace) => workspace.id === workspaceId)
        : scope.workspaces
    const match = yield* Effect.findFirstFilter(candidates, (workspace) =>
      queries
        .findFeedbackSourceById(env.DB, workspace.id, sourceId)
        .pipe(Effect.map((row) => (row ? Result.succeed({ workspace, projectId: row.project_id }) : Result.failVoid))),
    )
    const visibleMatch = Option.filter(match, ({ workspace, projectId }) =>
      scope.projects.some(
        (project) =>
          project.id === projectId &&
          project.workspace_id === workspace.id &&
          project.workspace_slug === workspace.slug,
      ),
    )
    if (Option.isNone(visibleMatch)) {
      return yield* coreFailure(HTTP_NOT_FOUND, 'Feedback source not found.')
    }
    const { workspace, projectId } = visibleMatch.value
    yield* checkedPageRead(() => {
      requireDataProject(scope, projectId, workspace.id)
      admin(workspace.role)
    })
    const loaded = yield* Effect.all(
      {
        sources: loadSources(env, workspace.id, projectId),
        summaries: loadSummaries(env, workspace.id, projectId),
        rows: queries
          .listFeedback(env.DB, workspace.id, {
            projectId,
            sourceId,
            ...(feedbackStatus ? { status: feedbackStatus } : undefined),
          })
          .pipe(Effect.map((rows) => rows.map((row) => commands.feedbackView(row)))),
      },
      { concurrency: 3 },
    )
    const source = loaded.sources.find((item) => item.id === sourceId)
    if (!source) {
      return yield* coreFailure(HTTP_NOT_FOUND, 'Feedback source not found.')
    }
    const summary = loaded.summaries.find((item) => item.sourceId === sourceId)
    return {
      source,
      sources: loaded.sources,
      rows: loaded.rows,
      ...(summary ? { summary } : undefined),
      status: feedbackStatus,
      projectId,
      workspaceSlug: workspace.slug,
    }
  })
}

const makeFeedbackReadHandlers = function makeFeedbackReadHandlers<R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Pick<FeedbackHandlers<R>, 'webFeedbackIndex' | 'webFeedbackDetail'> {
  return {
    webFeedbackIndex: (
      request: WebRequest,
      workspaceId: string,
      projectId: string,
    ): CoreReply<R | CorePlatformServices> =>
      Effect.flatMap(envSource, (env) =>
        coreReply(
          'webFeedbackIndex',
          FeedbackIndexSchema,
          webRead(env, { request, workspaceId, projectId }, (scope) =>
            Effect.gen(function* () {
              const workspace = yield* checkedPageRead(() => requireDataWorkspace(scope, workspaceId))
              yield* checkedPageRead(() => {
                requireDataProject(scope, projectId, workspaceId)
                admin(workspace.role)
              })
              return yield* Effect.all(
                {
                  sources: loadSources(env, workspaceId, projectId),
                  summaries: loadSummaries(env, workspaceId, projectId),
                },
                { concurrency: 2 },
              )
            }),
          ),
        ),
      ),
    webFeedbackDetail: (input) =>
      Effect.flatMap(envSource, (env) =>
        coreReply(
          'webFeedbackDetail',
          FeedbackDetailSchema,
          readFeedbackDetail(env, input).pipe(Effect.mapError(publicWebFailure)),
        ),
      ),
  }
}

const makeFeedbackMutationHandlers = function makeFeedbackMutationHandlers<R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Omit<FeedbackHandlers<R>, 'webFeedbackIndex' | 'webFeedbackDetail'> {
  const effectMutation = function effectMutation<S extends Schema.Top, A>(
    name: string,
    schema: S,
    operation: (ctx: ServiceCtx, input: unknown) => Effect.Effect<A, unknown, CorePlatformServices>,
  ): (proof: BrowserCommand, input: unknown) => CoreReply<R | CorePlatformServices, S> {
    return (proof, input) =>
      Effect.flatMap(envSource, (env) =>
        coreReply(
          name,
          schema,
          browserEffectCommand(env, proof, (ctx) => operation(ctx, input)),
        ),
      )
  }
  const mutation = function mutation<S extends Schema.Top, A>(
    name: string,
    schema: S,
    operation: (ctx: ServiceCtx, input: unknown) => Promise<A>,
  ): (proof: BrowserCommand, input: unknown) => CoreReply<R | CorePlatformServices, S> {
    return effectMutation(name, schema, (ctx, input) => Effect.promise(async () => operation(ctx, input)))
  }
  return {
    webCreateFeedbackSource: effectMutation('webCreateFeedbackSource', CreatedSource, sources.createFeedbackSource),
    webUpdateFeedbackSource: mutation('webUpdateFeedbackSource', Ok, sources.updateFeedbackSource),
    webRotateFeedbackSourceToken: effectMutation(
      'webRotateFeedbackSourceToken',
      Schema.Struct({ token: Schema.String }),
      sources.rotateFeedbackSourceToken,
    ),
    webRevokeFeedbackSource: mutation('webRevokeFeedbackSource', Ok, sources.revokeFeedbackSource),
    webUpdateFeedbackStatus: mutation('webUpdateFeedbackStatus', Ok, commands.updateFeedbackStatus),
    webConvertFeedback: effectMutation('webConvertFeedback', Converted, commands.convertFeedbackToIssue),
    webBulkReviewFeedback: mutation(
      'webBulkReviewFeedback',
      Schema.Struct({ updated: Schema.Number }),
      commands.bulkMarkReviewed,
    ),
    webBulkConvertFeedback: effectMutation(
      'webBulkConvertFeedback',
      Schema.Struct({ ...Converted.fields, convertedCount: Schema.Number }),
      commands.bulkConvertToIssue,
    ),
  }
}

export const makeFeedbackHandlers = <R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Types.Simplify<FeedbackHandlers<R>> => ({
  ...makeFeedbackReadHandlers(envSource),
  ...makeFeedbackMutationHandlers(envSource),
})
