import { String, Predicate, Iterable, Effect, Schema, Option, Result } from 'effect'
import type { Types } from 'effect'

import * as sources from '#commands/feedback-sources.ts'
import * as commands from '#commands/feedback.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { ScopeError } from '#contracts/errors.ts'
import { HTTP_FORBIDDEN, HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { checkedPageRead, requireDataProject, requireDataWorkspace } from '#contracts/web-data.ts'
import {
  FeedbackIndexSchema,
  FeedbackDetailSchema,
  StatusFields,
  CreatedSource,
  Converted,
  Ok,
} from '#contracts/web-schemas/feedback.ts'
import type { Source, Summary } from '#contracts/web-schemas/feedback.ts'
import type { CoreReply } from '#core/contract.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { SQLITE_TRUE } from '#db/sqlite-boolean.ts'
import * as queries from '#services/feedback.ts'

import { loadBrowserScope, publicWebFailure } from './authentication.ts'
import type { BrowserCommand } from './command-contract.ts'
import { browserCommand } from './command.ts'
import { webRead } from './issue-operations.ts'
import type { WebRequest } from './scope.ts'

type FeedbackCommand<R, Args extends unknown[] = []> = (proof: BrowserCommand, ...args: Args) => CoreReply<R>
interface FeedbackHandlers<R> {
  webFeedbackIndex: (request: WebRequest, workspaceId: string, projectId: string) => CoreReply<R>
  webFeedbackDetail: (
    ...args: [request: WebRequest, sourceId: string, status: string, workspaceId?: string]
  ) => CoreReply<R>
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
const TOKEN_PREVIEW_LENGTH = 12
const NO_RATINGS = 0
const PERCENT_UNIT = 100

type SourceProjection = Omit<Types.Mutable<typeof Source.Type>, 'allowedOrigins'> & { allowedOrigins: unknown }
type SummaryProjection = Types.DeepMutable<typeof Summary.Type> & { sourceName: string | null }
type SummaryQueryError = Effect.Error<ReturnType<typeof queries.readFeedbackSummary>>

const parseAllowedOrigins = function parseAllowedOrigins(origins: string | null): unknown {
  // oxlint-disable-next-line unicorn/no-null -- The source RPC encodes an unconfigured allowedOrigins list as null.
  return isNonEmptyText(origins) ? JSON.parse(origins) : null
}

const sourceDto = function sourceDto(row: queries.FeedbackSourceListRow): SourceProjection {
  return fieldsInOrder([
    ['id', row.id],
    ['name', row.name],
    ['description', row.description],
    ['isActive', row.is_active === SQLITE_TRUE],
    ['allowedOrigins', parseAllowedOrigins(row.allowed_origins)],
    ['tokenPreview', `${String.takeLeft(row.token_hash, TOKEN_PREVIEW_LENGTH)}…`],
    ['createdAt', row.created_at],
    ['revokedAt', row.revoked_at],
  ])
}
const summaryDtos = function summaryDtos(rows: queries.FeedbackSummaryRow[]): SummaryProjection[] {
  const map = new Map<string, SummaryProjection>()
  Iterable.forEach(rows, (row) => {
    const existing = map.get(row.source_id)
    const source = existing ?? { sourceId: row.source_id, sourceName: row.source_name, totalCount: 0, versions: [] }
    if (!existing) {
      map.set(row.source_id, source)
    }
    source.totalCount += row.total
    source.versions.push(
      fieldsInOrder([
        ['appVersion', row.app_version],
        ['totalCount', row.total],
        ['withCommentCount', row.with_comment_count],
        [
          'thumbsUpPct',
          // oxlint-disable-next-line unicorn/no-null -- The feedback summary RPC encodes an unrated aggregate as null.
          row.thumbs_total > NO_RATINGS ? Math.round((row.thumbs_up / row.thumbs_total) * PERCENT_UNIT) : null,
        ],
        // oxlint-disable-next-line unicorn/no-null -- The feedback summary RPC encodes an unrated aggregate as null.
        ['avgFiveStar', row.five_star_total > NO_RATINGS ? row.five_star_avg : null],
        ['lastSeenAt', row.last_seen_at],
      ]),
    )
  })
  return [...map.values()]
}
const loadSources = function loadSources(
  env: CoreEnvironment,
  workspaceId: string,
  projectId: string,
): Effect.Effect<SourceProjection[], unknown> {
  return queries
    .listFeedbackSources(env.DB, workspaceId, { projectId })
    .pipe(
      Effect.flatMap((rows) => Effect.try({ catch: publicWebFailure, try: () => rows.map((row) => sourceDto(row)) })),
    )
}
const loadSummaries = function loadSummaries(
  env: CoreEnvironment,
  workspaceId: string,
  projectId: string,
): Effect.Effect<SummaryProjection[], SummaryQueryError> {
  return queries.readFeedbackSummary(env.DB, workspaceId, { projectId }).pipe(Effect.map(summaryDtos))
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
): Effect.Effect<unknown, unknown> {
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
      // oxlint-disable-next-line unicorn/no-null -- The feedback detail RPC returns null when the requested source is unavailable.
      return null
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
            ...(feedbackStatus ? { status: feedbackStatus } : {}),
          })
          .pipe(
            Effect.map((rows) =>
              rows.map((item) =>
                fieldsInOrder([
                  ['id', item.id],
                  ['sourceId', item.source_id],
                  ['sourceName', item.source_name],
                  ['rating', item.rating],
                  ['ratingScale', item.rating_scale],
                  ['body', item.body],
                  ['submitterLabel', item.submitter_label],
                  ['sourceUrl', item.source_url],
                  ['appVersion', item.app_version],
                  ['status', item.status],
                  ['linkedIssueId', item.linked_issue_id],
                  ['createdAt', item.created_at],
                ]),
              ),
            ),
          ),
      },
      { concurrency: 3 },
    )
    const source = loaded.sources.find((item) => item.id === sourceId)
    if (!source) {
      // oxlint-disable-next-line unicorn/no-null -- The feedback detail RPC returns null when the requested source is unavailable.
      return null
    }
    return fieldsInOrder([
      ['source', source],
      ['sources', loaded.sources],
      ['rows', loaded.rows],
      // oxlint-disable-next-line unicorn/no-null -- The detail RPC includes a null summary when the source has no aggregate.
      ['summary', loaded.summaries.find((item) => item.sourceId === sourceId) ?? null],
      ['status', feedbackStatus],
      ['projectId', projectId],
      ['workspaceSlug', workspace.slug],
    ])
  })
}

const makeFeedbackReadHandlers = function makeFeedbackReadHandlers<R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Pick<FeedbackHandlers<R>, 'webFeedbackIndex' | 'webFeedbackDetail'> {
  return {
    webFeedbackIndex: (request: WebRequest, workspaceId: string, projectId: string): CoreReply<R> =>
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
    // oxlint-disable-next-line max-params -- The public feedback-detail RPC takes request, source ID, status and optional workspace ID in this order.
    webFeedbackDetail: (request: WebRequest, sourceId: string, status: string, workspaceId?: string): CoreReply<R> =>
      Effect.flatMap(envSource, (env) =>
        coreReply(
          'webFeedbackDetail',
          FeedbackDetailSchema,
          readFeedbackDetail(env, { request, sourceId, status, workspaceId }).pipe(Effect.mapError(publicWebFailure)),
        ),
      ),
  }
}

const makeFeedbackMutationHandlers = function makeFeedbackMutationHandlers<R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Omit<FeedbackHandlers<R>, 'webFeedbackIndex' | 'webFeedbackDetail'> {
  const mutation = function mutation<S extends Schema.Top, A>(
    name: string,
    schema: S,
    operation: (ctx: ServiceCtx, input: unknown) => Promise<A>,
  ): (proof: BrowserCommand, input: unknown) => CoreReply<R, S> {
    return (proof, input) =>
      Effect.flatMap(envSource, (env) =>
        coreReply(
          name,
          schema,
          browserCommand(env, proof, async (ctx) => operation(ctx, input)),
        ),
      )
  }
  return {
    webCreateFeedbackSource: mutation('webCreateFeedbackSource', CreatedSource, sources.createFeedbackSource),
    webUpdateFeedbackSource: mutation('webUpdateFeedbackSource', Ok, sources.updateFeedbackSource),
    webRotateFeedbackSourceToken: mutation(
      'webRotateFeedbackSourceToken',
      Schema.Struct({ token: Schema.String }),
      sources.rotateFeedbackSourceToken,
    ),
    webRevokeFeedbackSource: mutation('webRevokeFeedbackSource', Ok, sources.revokeFeedbackSource),
    webUpdateFeedbackStatus: mutation('webUpdateFeedbackStatus', Ok, commands.updateFeedbackStatus),
    webConvertFeedback: mutation('webConvertFeedback', Converted, commands.convertFeedbackToIssue),
    webBulkReviewFeedback: mutation(
      'webBulkReviewFeedback',
      Schema.Struct({ updated: Schema.Number }),
      commands.bulkMarkReviewed,
    ),
    webBulkConvertFeedback: mutation(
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
