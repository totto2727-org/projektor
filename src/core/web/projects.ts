import { and, desc, eq, sql } from 'drizzle-orm'
import type { Types } from 'effect'
import { Array, DateTime, Effect, Predicate } from 'effect'

import * as commands from '#commands/projects.ts'
import { defaultFlowMetricsStartDate, flowMetricsUtcMidnight } from '#contracts/flow-metrics-range.ts'
import { HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import type { CorePlatformServices } from '#contracts/runtime-platform.ts'
import { LAST_SECOND_OF_DAY } from '#contracts/time.ts'
import {
  CreatedProjectSchema,
  ProjectMutationResultSchema,
  ProjectOverviewSchema,
  ProjectSummariesSchema,
} from '#contracts/web-schemas/projects.ts'
import type { Project, RecentIssue } from '#contracts/web-schemas/projects.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { drizzle, schema } from '#db'
import { queryEffect } from '#services/errors.ts'
import type { DataQueryError } from '#services/errors.ts'
import { getFlowMetrics } from '#services/flow-metrics.ts'
import { findProjectById } from '#services/projects.ts'
import type { WikiListOptions } from '#services/wiki.ts'
import { listWikiPages } from '#services/wiki.ts'

import { loadBrowserScope } from './authentication.ts'
import type { BrowserCommand } from './command-contract.ts'
import { browserCommand, browserEffectCommand } from './command.ts'
import { checkedPageRead, requireDataProject, visibleProjectPredicate } from './data-context.ts'
import { webRead } from './issue-operations.ts'
import type { RequestScope, WebRequest } from './scope.ts'

const RECENT_PROJECT_ITEM_LIMIT = 5

interface ProjectHandlers<R> {
  webProjectCatalog: (
    request: WebRequest,
    includeArchived: boolean,
  ) => Effect.Effect<string, never, R | CorePlatformServices>
  webProjectOverview: (
    request: WebRequest,
    workspaceId: string,
    projectId: string,
  ) => Effect.Effect<string, never, R | CorePlatformServices>
  webCreateProject: (proof: BrowserCommand, input: unknown) => Effect.Effect<string, never, R | CorePlatformServices>
  webUpdateProject: (
    proof: BrowserCommand,
    id: string,
    input: unknown,
  ) => Effect.Effect<string, never, R | CorePlatformServices>
}

interface RecentProjectIssueOptions {
  workspaceId: string
  projectId: string
  scope: RequestScope
}

type RecentProjectIssueRow = Pick<typeof schema.issues.$inferSelect, 'id' | 'number' | 'title'> & {
  project_key: typeof schema.projects.$inferSelect.key | null
  status_name: typeof schema.taskStatuses.$inferSelect.name | null
  status_key: typeof schema.taskStatuses.$inferSelect.key | null
  status_category: typeof schema.taskStatuses.$inferSelect.category | null
  updated_at: typeof schema.issues.$inferSelect.updatedAt
}

const projectForBrowser = function projectForBrowser({
  id,
  name,
  key,
  slug,
  description,
  archivedAt,
  workspaceId,
  createdAt,
  updatedAt,
}: typeof schema.projects.$inferSelect): Project {
  return {
    id,
    name,
    key,
    workspaceId,
    createdAt,
    updatedAt,
    ...(Predicate.isNullish(slug) ? undefined : { slug }),
    ...(Predicate.isNullish(description) ? undefined : { description }),
    ...(Predicate.isNullish(archivedAt) ? undefined : { archivedAt }),
  }
}

const recentIssueForBrowser = function recentIssueForBrowser({
  project_key,
  status_name,
  status_key,
  status_category,
  ...issue
}: RecentProjectIssueRow): RecentIssue {
  return {
    ...issue,
    ...(Predicate.isNullish(project_key) ? undefined : { project_key }),
    ...(Predicate.isNullish(status_name) ? undefined : { status_name }),
    ...(Predicate.isNullish(status_key) ? undefined : { status_key }),
    ...(Predicate.isNullish(status_category) ? undefined : { status_category }),
  }
}

const sixWeekRange = function sixWeekRange(now = DateTime.nowUnsafe()): {
  since: number
  until: number
} {
  const monday = defaultFlowMetricsStartDate(now)
  const midnight = flowMetricsUtcMidnight(now)
  return {
    since: DateTime.toEpochSeconds(monday),
    until: DateTime.toEpochSeconds(midnight) + LAST_SECOND_OF_DAY,
  }
}

const listRecentProjectWikiPages = function listRecentProjectWikiPages(
  db: CoreEnvironment['DB'],
  workspaceId: string,
  options: WikiListOptions,
): ReturnType<typeof listWikiPages> {
  return listWikiPages(db, workspaceId, options).pipe(
    Effect.map((pages) =>
      Array.take(
        pages.toSorted((left, right) => right.updated_at - left.updated_at || right.id.localeCompare(left.id)),
        RECENT_PROJECT_ITEM_LIMIT,
      ),
    ),
  )
}

const listRecentProjectIssues = function listRecentProjectIssues(
  db: CoreEnvironment['DB'],
  { workspaceId, projectId, scope }: RecentProjectIssueOptions,
): Effect.Effect<RecentIssue[], DataQueryError> {
  const orm = drizzle(db, { schema })
  return queryEffect('recently-updated-project-issues', async () =>
    orm
      .select({
        id: schema.issues.id,
        number: schema.issues.number,
        title: schema.issues.title,
        project_key: schema.projects.key,
        status_name: schema.taskStatuses.name,
        status_key: schema.taskStatuses.key,
        status_category: schema.taskStatuses.category,
        updated_at: schema.issues.updatedAt,
      })
      .from(schema.issues)
      .leftJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
      .leftJoin(schema.taskStatuses, eq(schema.issues.statusId, schema.taskStatuses.id))
      .where(
        and(
          eq(schema.issues.workspaceId, workspaceId),
          eq(schema.issues.projectId, projectId),
          visibleProjectPredicate(scope, workspaceId, schema.issues.projectId),
        ),
      )
      .orderBy(desc(schema.issues.updatedAt), desc(schema.issues.id))
      .limit(RECENT_PROJECT_ITEM_LIMIT)
      .all(),
  ).pipe(Effect.map((rows) => rows.map((row) => recentIssueForBrowser(row))))
}

export const makeProjectHandlers = <R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Types.Simplify<ProjectHandlers<R>> => ({
  webProjectCatalog: (request: WebRequest, includeArchived: boolean) =>
    Effect.flatMap(envSource, (env) =>
      coreReply(
        'webProjectCatalog',
        ProjectSummariesSchema,
        Effect.gen(function* () {
          const scope = yield* loadBrowserScope(env, request, { workspaceHint: '', projectHint: '' })
          return yield* commands.listProjectsAcrossWorkspaces(scope.user.id, env.DB, includeArchived)
        }),
      ),
    ),
  webProjectOverview: (request: WebRequest, workspaceId: string, projectId: string) =>
    Effect.flatMap(envSource, (env) =>
      coreReply(
        'webProjectOverview',
        ProjectOverviewSchema,
        webRead(env, { request, workspaceId, projectId }, (scope) =>
          Effect.gen(function* () {
            yield* checkedPageRead(() => requireDataProject(scope, projectId, workspaceId))
            const project = yield* findProjectById(env.DB, workspaceId, projectId)
            if (!project) {
              return yield* coreFailure(HTTP_NOT_FOUND, 'Selected project is not accessible.')
            }
            const [issues, wiki, flow] = yield* Effect.all(
              [
                listRecentProjectIssues(env.DB, { workspaceId, projectId, scope }),
                listRecentProjectWikiPages(env.DB, workspaceId, {
                  projectId,
                  visibility: visibleProjectPredicate(scope, workspaceId, sql`wiki_pages.project_id`),
                }),
                getFlowMetrics(env.DB, workspaceId, { projectId, ...sixWeekRange(), granularity: 'week' }),
              ],
              { concurrency: 3 },
            )
            return fieldsInOrder([
              ['project', projectForBrowser(project)],
              ['issues', issues],
              ['wiki', wiki],
              ['flow', flow],
            ])
          }),
        ),
      ),
    ),
  webCreateProject: (proof: BrowserCommand, input: unknown) =>
    Effect.flatMap(envSource, (env) =>
      coreReply(
        'webCreateProject',
        CreatedProjectSchema,
        browserEffectCommand(env, proof, (ctx) => commands.createProject(ctx, input)),
      ),
    ),
  webUpdateProject: (proof: BrowserCommand, id: string, input: unknown) =>
    Effect.flatMap(envSource, (env) =>
      coreReply(
        'webUpdateProject',
        ProjectMutationResultSchema,
        browserCommand(env, proof, async (ctx) => commands.updateProject(ctx, id, input)),
      ),
    ),
})
