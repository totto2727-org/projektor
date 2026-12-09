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
import { runDynamicD1All } from '#db/reylo.ts'
import type { DataQueryError } from '#services/errors.ts'
import { getFlowMetrics } from '#services/flow-metrics.ts'
import { findProjectById } from '#services/projects.ts'
import type { Project as StoredProject } from '#services/projects.ts'
import type { WikiListOptions } from '#services/wiki.ts'
import { listWikiPages } from '#services/wiki.ts'

import { loadBrowserScope } from './authentication.ts'
import type { BrowserCommand } from './command-contract.ts'
import { browserEffectCommand } from './command.ts'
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

interface RecentProjectIssueRow {
  id: string
  number: number
  title: string
  project_key: string | null
  status_name: string | null
  status_key: string | null
  status_category: string | null
  updated_at: number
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
}: StoredProject): Project {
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
  const vis = visibleProjectPredicate(scope, workspaceId, 'issues.project_id')
  const clauses = ['issues.workspace_id = ?', 'issues.project_id = ?']
  const params: unknown[] = [workspaceId, projectId]
  if (vis) {
    clauses.push(`(${vis.sql})`)
    params.push(...vis.params)
  }
  params.push(RECENT_PROJECT_ITEM_LIMIT)
  return runDynamicD1All<RecentProjectIssueRow>(db, 'recently-updated-project-issues', {
    params,
    sql: `SELECT
      issues.id,
      issues.number,
      issues.title,
      projects.key AS project_key,
      task_statuses.name AS status_name,
      task_statuses.key AS status_key,
      task_statuses.category AS status_category,
      issues.updated_at
    FROM issues
    LEFT JOIN projects ON issues.project_id = projects.id
    LEFT JOIN task_statuses ON issues.status_id = task_statuses.id
    WHERE ${clauses.join(' AND ')}
    ORDER BY issues.updated_at DESC, issues.id DESC
    LIMIT ?`,
  }).pipe(Effect.map((rows) => rows.map((row) => recentIssueForBrowser(row))))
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
                  visibility: visibleProjectPredicate(scope, workspaceId, 'wiki_pages.project_id'),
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
        browserEffectCommand(env, proof, (ctx) => commands.updateProject(ctx, id, input)),
      ),
    ),
})
