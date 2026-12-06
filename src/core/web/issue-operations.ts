import { Effect, Predicate, Schema } from 'effect'

import { ScopeError } from '#contracts/errors.ts'
import { HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import type { ReviewFilter } from '#contracts/review-targets.ts'
import type { CorePlatformServices } from '#contracts/runtime-platform.ts'
import { SearchResultsSchema, WikiSearchResultsSchema } from '#contracts/web-schemas/issue-actions.ts'
import {
  AttachmentsSchema,
  CommentsSchema,
  IssuePageSchema,
  IssueSchema,
  LinksSchema,
  MemberSchema,
  StatusesSchema,
  TaskTypesSchema,
} from '#contracts/web-schemas/issues.ts'
import type { Issue } from '#contracts/web-schemas/issues.ts'
import { SprintSchema } from '#contracts/web-schemas/planning.ts'
import type { CoreReply } from '#core/contract.ts'
import { coreReply } from '#core/contract.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { findSprintById, listSprints } from '#services/sprints.ts'
import { listTaskStatuses } from '#services/task-statuses.ts'
import { listTaskTypes } from '#services/task-types.ts'
import { listWorkspaceMembers } from '#services/workspaces.ts'

import { loadBrowserScope, publicWebFailure } from './authentication.ts'
import { checkedPageRead, authorizeDataEntity, requireDataWorkspace } from './data-context.ts'
import * as data from './issue-data.ts'
import type { IssueLocator, IssueReadContext } from './issue-data.ts'
import type { RequestScope, WebRequest } from './scope.ts'

type WorkspaceReadScope = RequestScope &
  Readonly<{ selection: Extract<RequestScope['selection'], { kind: 'workspace' }> }>

export const webRead = function webRead<A, E>(
  env: CoreEnvironment,
  { request, workspaceId, projectId }: { request: WebRequest; workspaceId: string; projectId?: string },
  operation: (scope: WorkspaceReadScope) => Effect.Effect<A, E>,
): Effect.Effect<A, unknown, CorePlatformServices> {
  return Effect.gen(function* () {
    const base = yield* loadBrowserScope(env, request, { workspaceHint: '', projectHint: projectId ?? '' })
    const workspace = yield* Effect.try({ catch: publicWebFailure, try: () => requireDataWorkspace(base, workspaceId) })
    const scope: WorkspaceReadScope = { ...base, selection: { kind: 'workspace', workspace } }
    return yield* operation(scope)
  }).pipe(Effect.mapError(publicWebFailure))
}

type IssueReadArguments = [request: WebRequest, locator: IssueLocator]

interface IssueSearchInput {
  workspaceId: string
  query: string
  projectId?: string
  review?: ReviewFilter
}

interface IssueReadHandlers<R> {
  webIssue: (...args: IssueReadArguments) => CoreReply<R | CorePlatformServices>
  webIssuePage: (request: WebRequest, workspaceId: string, query: string) => CoreReply<R | CorePlatformServices>
  webIssueSearch: (request: WebRequest, input: IssueSearchInput) => CoreReply<R | CorePlatformServices>
  webIssueComments: (...args: IssueReadArguments) => CoreReply<R | CorePlatformServices>
  webIssueLinks: (...args: IssueReadArguments) => CoreReply<R | CorePlatformServices>
  webIssueAttachments: (...args: IssueReadArguments) => CoreReply<R | CorePlatformServices>
  webWikiAttachmentSearch: (
    request: WebRequest,
    workspaceId: string,
    query: string,
  ) => CoreReply<R | CorePlatformServices>
  webIssueLookups: (request: WebRequest, workspaceId: string) => CoreReply<R | CorePlatformServices>
  webIssueMembers: (request: WebRequest, workspaceId: string) => CoreReply<R | CorePlatformServices>
  webSprints: (request: WebRequest, workspaceId: string, projectId: string) => CoreReply<R | CorePlatformServices>
  webSprint: (request: WebRequest, workspaceId: string, sprintId: string) => CoreReply<R | CorePlatformServices>
}

type IssueReply<R> = <S extends Schema.Top, A, E>(
  operation: string,
  schema: S,
  read: (env: CoreEnvironment) => Effect.Effect<A, E, CorePlatformServices>,
) => CoreReply<R | CorePlatformServices, S>

const makeIssueReply = function makeIssueReply<R>(envSource: Effect.Effect<CoreEnvironment, never, R>): IssueReply<R> {
  return (operation, schema, read) => Effect.flatMap(envSource, (env) => coreReply(operation, schema, read(env)))
}

interface RelatedIssueOptions<S extends Schema.Top, A, E> {
  name: string
  schema: S
  read: (context: IssueReadContext, workspaceId: string, issue: Issue) => Effect.Effect<A, E>
}

const makeRelatedIssueHandler = function makeRelatedIssueHandler<R, S extends Schema.Top, A, E>(
  reply: IssueReply<R>,
  { name, schema, read }: RelatedIssueOptions<S, A, E>,
): (...args: IssueReadArguments) => CoreReply<R | CorePlatformServices, S> {
  return (request, locator) =>
    reply(name, schema, (env) =>
      webRead(env, { ...locator, request }, (scope) => {
        const context = { db: env.DB, scope }
        return Effect.flatMap(data.readDataIssue(context, locator), (issue) =>
          read(context, scope.selection.workspace.id, issue),
        )
      }),
    )
}

export const makeIssueReadHandlers = <R>(envSource: Effect.Effect<CoreEnvironment, never, R>): IssueReadHandlers<R> => {
  const reply = makeIssueReply(envSource)
  return {
    webIssue: (request, locator) =>
      reply('webIssue', IssueSchema, (env) =>
        webRead(env, { ...locator, request }, (scope) => data.readDataIssue({ db: env.DB, scope }, locator)),
      ),
    webIssuePage: (request: WebRequest, workspaceId: string, query: string): CoreReply<R | CorePlatformServices> =>
      reply('webIssuePage', IssuePageSchema, (env) =>
        webRead(
          env,
          { request, workspaceId, projectId: new URLSearchParams(query).get('project') ?? undefined },
          (scope) => data.readDataIssuePage({ db: env.DB, scope }, workspaceId, new URLSearchParams(query)),
        ),
      ),
    webIssueSearch: (request, { workspaceId, query, projectId, review }) =>
      reply('webIssueSearch', SearchResultsSchema, (env) =>
        webRead(env, { request, workspaceId, projectId }, (scope) =>
          data.searchDataIssues({ db: env.DB, scope }, workspaceId, { query, projectId, review }),
        ),
      ),
    webIssueComments: makeRelatedIssueHandler(reply, {
      name: 'webIssueComments',
      schema: CommentsSchema,
      read: ({ db }, workspaceId, issue) => data.readDataComments(db, workspaceId, issue),
    }),
    webIssueLinks: makeRelatedIssueHandler(reply, {
      name: 'webIssueLinks',
      schema: LinksSchema,
      read: data.readDataLinks,
    }),
    webIssueAttachments: makeRelatedIssueHandler(reply, {
      name: 'webIssueAttachments',
      schema: AttachmentsSchema,
      read: data.readDataAttachments,
    }),
    webWikiAttachmentSearch: (
      request: WebRequest,
      workspaceId: string,
      query: string,
    ): CoreReply<R | CorePlatformServices> =>
      reply('webWikiAttachmentSearch', WikiSearchResultsSchema, (env) =>
        webRead(env, { request, workspaceId }, (scope) =>
          data.searchDataWikiAttachments({ db: env.DB, scope }, workspaceId, query),
        ),
      ),
    webIssueLookups: (request: WebRequest, workspaceId: string): CoreReply<R | CorePlatformServices> =>
      reply('webIssueLookups', Schema.Struct({ statuses: StatusesSchema, taskTypes: TaskTypesSchema }), (env) =>
        webRead(env, { request, workspaceId }, () =>
          Effect.all(
            {
              statuses: listTaskStatuses(env.DB, workspaceId).pipe(
                Effect.map((rows) =>
                  rows.map(({ color, ...status }) => (Predicate.isNullish(color) ? status : { ...status, color })),
                ),
              ),
              taskTypes: listTaskTypes(env.DB, workspaceId),
            },
            { concurrency: 2 },
          ),
        ),
      ),
    webIssueMembers: (request: WebRequest, workspaceId: string): CoreReply<R | CorePlatformServices> =>
      reply('webIssueMembers', Schema.Array(MemberSchema), (env) =>
        webRead(env, { request, workspaceId }, () => listWorkspaceMembers(env.DB, workspaceId)),
      ),
    webSprints: (request: WebRequest, workspaceId: string, projectId: string): CoreReply<R | CorePlatformServices> =>
      reply('webSprints', Schema.Array(SprintSchema), (env) =>
        webRead(env, { request, workspaceId }, (scope) =>
          Effect.gen(function* () {
            if (!scope.projects.some((project) => project.id === projectId && project.workspace_id === workspaceId)) {
              return yield* new ScopeError(HTTP_NOT_FOUND, 'Selected project is not accessible.')
            }
            return yield* listSprints(env.DB, workspaceId, { projectId })
          }),
        ),
      ),
    webSprint: (request: WebRequest, workspaceId: string, sprintId: string): CoreReply<R | CorePlatformServices> =>
      reply('webSprint', SprintSchema, (env) =>
        webRead(env, { request, workspaceId }, (scope) =>
          Effect.gen(function* () {
            const sprint = yield* findSprintById(env.DB, workspaceId, sprintId)
            return yield* checkedPageRead(() => authorizeDataEntity(scope, workspaceId, sprint))
          }),
        ),
      ),
  }
}
