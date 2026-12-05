import { Effect, Predicate, Schema } from 'effect'

import { ScopeError } from '#contracts/errors.ts'
import { HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import type { ReviewFilter } from '#contracts/review-targets.ts'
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
import { CoreReadServices } from './read-services.ts'
import type { RequestScope, WebRequest } from './scope.ts'

type WorkspaceReadScope = RequestScope &
  Readonly<{ selection: Extract<RequestScope['selection'], { kind: 'workspace' }> }>

export const webRead = function webRead<A, E>(
  env: CoreEnvironment,
  { request, workspaceId, projectId }: { request: WebRequest; workspaceId: string; projectId?: string },
  operation: (scope: WorkspaceReadScope) => Effect.Effect<A, E, CoreReadServices>,
): Effect.Effect<A, unknown> {
  return Effect.gen(function* () {
    const base = yield* loadBrowserScope(env, request, { workspaceHint: '', projectHint: projectId ?? '' })
    const workspace = yield* Effect.try({ catch: publicWebFailure, try: () => requireDataWorkspace(base, workspaceId) })
    const scope: WorkspaceReadScope = { ...base, selection: { kind: 'workspace', workspace } }
    return yield* operation(scope).pipe(Effect.provideService(CoreReadServices, { db: env.DB }))
  }).pipe(Effect.mapError(publicWebFailure))
}

type IssueReadArguments = [request: WebRequest, workspaceId: string, identifier: string, projectId?: string]

type IssueSearchArguments = [
  request: WebRequest,
  workspaceId: string,
  query: string,
  projectId?: string,
  review?: ReviewFilter,
]

interface IssueReadHandlers<R> {
  webIssue: (...args: IssueReadArguments) => CoreReply<R>
  webIssuePage: (request: WebRequest, workspaceId: string, query: string) => CoreReply<R>
  webIssueSearch: (...args: IssueSearchArguments) => CoreReply<R>
  webIssueComments: (...args: IssueReadArguments) => CoreReply<R>
  webIssueLinks: (...args: IssueReadArguments) => CoreReply<R>
  webIssueAttachments: (...args: IssueReadArguments) => CoreReply<R>
  webWikiAttachmentSearch: (request: WebRequest, workspaceId: string, query: string) => CoreReply<R>
  webIssueLookups: (request: WebRequest, workspaceId: string) => CoreReply<R>
  webIssueMembers: (request: WebRequest, workspaceId: string) => CoreReply<R>
  webSprints: (request: WebRequest, workspaceId: string, projectId: string) => CoreReply<R>
  webSprint: (request: WebRequest, workspaceId: string, sprintId: string) => CoreReply<R>
}

type IssueReply<R> = <S extends Schema.Top, A, E>(
  operation: string,
  schema: S,
  read: (env: CoreEnvironment) => Effect.Effect<A, E>,
) => CoreReply<R, S>

const makeIssueReply = function makeIssueReply<R>(envSource: Effect.Effect<CoreEnvironment, never, R>): IssueReply<R> {
  return (operation, schema, read) => Effect.flatMap(envSource, (env) => coreReply(operation, schema, read(env)))
}

interface RelatedIssueOptions<S extends Schema.Top, A, E> {
  name: string
  schema: S
  read: (scope: WorkspaceReadScope, issue: Issue) => Effect.Effect<A, E, CoreReadServices>
}

const makeRelatedIssueHandler = function makeRelatedIssueHandler<R, S extends Schema.Top, A, E>(
  reply: IssueReply<R>,
  { name, schema, read }: RelatedIssueOptions<S, A, E>,
): (...args: IssueReadArguments) => CoreReply<R, S> {
  // oxlint-disable-next-line eslint/max-params -- Comments, links and attachments share the positional native RPC used in Web issue data.
  return (request, workspaceId, identifier, projectId) =>
    reply(name, schema, (env) =>
      webRead(env, { request, workspaceId, projectId }, (scope) =>
        Effect.flatMap(data.readDataIssue(scope, { workspaceId, identifier, projectId }), (issue) =>
          read(scope, issue),
        ),
      ),
    )
}

export const makeIssueReadHandlers = <R>(envSource: Effect.Effect<CoreEnvironment, never, R>): IssueReadHandlers<R> => {
  const reply = makeIssueReply(envSource)
  return {
    // oxlint-disable-next-line eslint/max-params -- Web issue lookup sends request, workspace, identifier and optional project as positional native RPC arguments.
    webIssue: (request: WebRequest, workspaceId: string, identifier: string, projectId?: string): CoreReply<R> =>
      reply('webIssue', IssueSchema, (env) =>
        webRead(env, { request, workspaceId, projectId }, (scope) =>
          data.readDataIssue(scope, { workspaceId, identifier, projectId }),
        ),
      ),
    webIssuePage: (request: WebRequest, workspaceId: string, query: string): CoreReply<R> =>
      reply('webIssuePage', IssuePageSchema, (env) =>
        webRead(
          env,
          { request, workspaceId, projectId: new URLSearchParams(query).get('project') ?? undefined },
          (scope) => data.readDataIssuePage(scope, workspaceId, new URLSearchParams(query)),
        ),
      ),
    // oxlint-disable-next-line eslint/max-params -- Web issue search sends request, workspace, query, project and review filter as positional native RPC arguments.
    webIssueSearch: (
      request: WebRequest,
      workspaceId: string,
      query: string,
      projectId?: string,
      review?: ReviewFilter,
    ): CoreReply<R> =>
      reply('webIssueSearch', SearchResultsSchema, (env) =>
        webRead(env, { request, workspaceId, projectId }, (scope) =>
          data.searchDataIssues(scope, workspaceId, { query, projectId, review }),
        ),
      ),
    webIssueComments: makeRelatedIssueHandler(reply, {
      name: 'webIssueComments',
      schema: CommentsSchema,
      read: (scope, issue) => data.readDataComments(scope.selection.workspace.id, issue),
    }),
    webIssueLinks: makeRelatedIssueHandler(reply, {
      name: 'webIssueLinks',
      schema: LinksSchema,
      read: (scope, issue) => data.readDataLinks(scope, scope.selection.workspace.id, issue),
    }),
    webIssueAttachments: makeRelatedIssueHandler(reply, {
      name: 'webIssueAttachments',
      schema: AttachmentsSchema,
      read: (scope, issue) => data.readDataAttachments(scope, scope.selection.workspace.id, issue),
    }),
    webWikiAttachmentSearch: (request: WebRequest, workspaceId: string, query: string): CoreReply<R> =>
      reply('webWikiAttachmentSearch', WikiSearchResultsSchema, (env) =>
        webRead(env, { request, workspaceId }, (scope) => data.searchDataWikiAttachments(scope, workspaceId, query)),
      ),
    webIssueLookups: (request: WebRequest, workspaceId: string): CoreReply<R> =>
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
    webIssueMembers: (request: WebRequest, workspaceId: string): CoreReply<R> =>
      reply('webIssueMembers', Schema.Array(MemberSchema), (env) =>
        webRead(env, { request, workspaceId }, () => listWorkspaceMembers(env.DB, workspaceId)),
      ),
    webSprints: (request: WebRequest, workspaceId: string, projectId: string): CoreReply<R> =>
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
    webSprint: (request: WebRequest, workspaceId: string, sprintId: string): CoreReply<R> =>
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
