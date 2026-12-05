import { String, Predicate, Effect, Schema } from 'effect'
import type { JSX } from 'react'

import {
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  HTTP_BAD_GATEWAY,
  HTTP_UNPROCESSABLE_CONTENT,
} from '#contracts/http-status.ts'
import { AGGREGATE_PAGE_SIZE, MAX_AGGREGATE_ISSUES } from '#contracts/web-limits.ts'
import { IssuePageSchema } from '#contracts/web-schemas/planning.ts'
import type { RequestScope } from '#core/web/scope.ts'
import { readDataIssuePage, readSprints } from '@/features/issues/data.ts'
import type { PageFailure, RequestServices } from '@/request.ts'
import { checkedPageRead, dataError, requireDataProject, requireDataWorkspace } from '@/server/data-context.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'

import { readFlowMetrics, readCodeHeatmap } from './data.ts'
import { dateEpochEnd, dateEpochStart, rangeFromUrl } from './helpers.ts'
import { MetricsWindowSchema, SprintListModeSchema } from './input-schemas.ts'
import type { SprintIssue } from './types.ts'
import { MetricsDashboard, SprintManager } from './widgets.tsx'

type PlanningView = Effect.Effect<JSX.Element, PageFailure, RequestServices>

const decodeIssuePage = Schema.decodeEffect(IssuePageSchema)
const decodeSprintListMode = Schema.decodeEffect(Schema.String.pipe(Schema.decodeTo(SprintListModeSchema)))
const decodeMetricsWindow = Schema.decodeEffect(
  Schema.Record(Schema.String, Schema.String).pipe(Schema.decodeTo(MetricsWindowSchema)),
)

const selectedProject = function selectedProject(
  scope: RequestScope,
  projectId: string,
  workspaceId: string,
): Effect.Effect<ReturnType<typeof requireDataProject>, ApiError | ScopeError> {
  return checkedPageRead(() => {
    requireDataWorkspace(scope, workspaceId)
    return requireDataProject(scope, projectId, workspaceId)
  })
}

const readSprintIssuePage = function readSprintIssuePage(
  workspaceId: string,
  projectId: string,
  cursor: string,
): Effect.Effect<typeof IssuePageSchema.Type, PageFailure, RequestServices> {
  const query = new URLSearchParams({ project: projectId, limit: globalThis.String(AGGREGATE_PAGE_SIZE) })
  if (String.isNonEmpty(cursor)) {
    query.set('cursor', cursor)
  }
  return readDataIssuePage(workspaceId, query).pipe(Effect.flatMap(decodeIssuePage), Effect.mapError(dataError))
}

/**
 * Fully page scoped issue DTOs on the server, including completed velocity history.
 *
 * @param {string} projectId The project whose sprint issues to load.
 * @param {string} workspaceSlug The workspace that owns the project.
 * @param {RequestScope} scope The request scope used to authorize the project and workspace.
 * @returns {ReturnType<typeof loadSprintIssues>} An effect that loads the project's issues with their sprint and velocity fields.
 */
export const loadSprintIssues = function loadSprintIssues(
  projectId: string,
  workspaceSlug: string,
  scope: RequestScope,
): Effect.Effect<SprintIssue[], PageFailure, RequestServices> {
  return Effect.gen(function* () {
    const workspace = scope.workspaces.find((item) => item.slug === workspaceSlug)
    if (!workspace) {
      return yield* new ScopeError(HTTP_FORBIDDEN, 'Selected workspace is not accessible.')
    }
    yield* selectedProject(scope, projectId, workspace.id)
    const issues: SprintIssue[] = []
    const cursors = new Set<string>()
    // oxlint-disable-next-line rules/no-let -- The sprint-page cursor advances after each fetched page and repeat check.
    let cursor = ''
    do {
      const page = yield* readSprintIssuePage(workspace.id, projectId, cursor)
      issues.push(...page.items)
      const { nextCursor } = page
      const nextPageCursor =
        Predicate.isNotNullish(nextCursor) && String.isNonEmpty(nextCursor) ? nextCursor : undefined
      if (
        issues.length > MAX_AGGREGATE_ISSUES ||
        (issues.length === MAX_AGGREGATE_ISSUES && Predicate.isNotNullish(nextPageCursor))
      ) {
        return yield* new ApiError({
          kind: 'request',
          status: HTTP_UNPROCESSABLE_CONTENT,
          message: `Sprint overview supports at most ${MAX_AGGREGATE_ISSUES} issues. Use the paginated issue list for larger projects.`,
        })
      }
      if (Predicate.isNotNullish(nextPageCursor)) {
        if (cursors.has(nextPageCursor)) {
          return yield* new ApiError({
            kind: 'schema',
            status: HTTP_BAD_GATEWAY,
            message: 'Repeated issue pagination cursor',
          })
        }
        cursors.add(nextPageCursor)
      }
      cursor = nextPageCursor ?? ''
    } while (String.isNonEmpty(cursor))
    return issues
  })
}
export const renderSprints = function renderSprints(scope: RequestScope, url: URL): PlanningView {
  return Effect.gen(function* () {
    if (scope.selection.kind !== 'project') {
      return <p className='text-text-muted'>Select a project to view its sprints.</p>
    }
    const { project, workspace } = scope.selection
    yield* selectedProject(scope, project.id, workspace.id)
    const mode = yield* decodeSprintListMode(url.searchParams.get('status') ?? 'all').pipe(
      Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Invalid sprint status view.')),
    )
    const [sprints, issues] = yield* Effect.all(
      [readSprints(workspace.id, project.id), loadSprintIssues(project.id, workspace.slug, scope)],
      { concurrency: 2 },
    )
    return (
      <SprintManager
        key={`${workspace.slug}:${project.id}`}
        project={project}
        projectId={project.id}
        workspaceSlug={workspace.slug}
        // oxlint-disable-next-line react-perf/jsx-no-new-array-as-prop -- The selected sprint status filters this request's server data.
        initialSprints={mode === 'all' ? sprints : sprints.filter((sprint) => sprint.status === mode)}
        allSprints={sprints}
        mode={mode}
        initialIssues={issues}
      />
    )
  })
}
export const renderMetrics = function renderMetrics(scope: RequestScope, url: URL): PlanningView {
  return Effect.gen(function* () {
    if (scope.selection.kind !== 'project') {
      return <p className='text-text-muted'>Select a project to view metrics.</p>
    }
    const { project, workspace } = scope.selection
    yield* selectedProject(scope, project.id, workspace.id)
    const fallback = rangeFromUrl(new URL(url.pathname, url.origin))
    const window = yield* decodeMetricsWindow({
      projectId: project.id,
      workspaceSlug: workspace.slug,
      since: url.searchParams.get('since') ?? fallback.since,
      until: url.searchParams.get('until') ?? fallback.until,
      granularity: url.searchParams.get('granularity') ?? fallback.granularity,
      heatmapMode: url.searchParams.get('heatmapMode') ?? 'claims',
      prefix: url.searchParams.get('prefix') ?? '',
    }).pipe(Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Invalid metrics date range or chart options.')))
    // oxlint-disable-next-line react-perf/jsx-no-new-object-as-prop -- The effective date range belongs to this SSR request.
    const range = { since: window.since, until: window.until, granularity: window.granularity }
    const mode = window.heatmapMode
    const { prefix } = window
    const queryRange = {
      projectId: project.id,
      since: dateEpochStart(range.since),
      until: dateEpochEnd(range.until),
      granularity: range.granularity,
      mode,
      prefix,
    }
    const [metrics, heatmap] = yield* Effect.all(
      [
        readFlowMetrics(workspace.id, queryRange),
        readCodeHeatmap(workspace.id, queryRange).pipe(
          Effect.map((data) => ({ data, error: undefined })),
          Effect.catch(() =>
            Effect.succeed({
              data: undefined,
              error: 'Failed to load code heatmap. Try applying the range again.',
            }),
          ),
        ),
      ],
      { concurrency: 2 },
    )
    // Canonical links carry the selected project/workspace and the effective default range.
    const canonical = new URL(url)
    canonical.searchParams.set('projectId', project.id)
    canonical.searchParams.set('workspace', workspace.slug)
    canonical.searchParams.set('since', range.since)
    canonical.searchParams.set('until', range.until)
    canonical.searchParams.set('granularity', range.granularity)
    return (
      <MetricsDashboard
        key={`${workspace.slug}:${project.id}:${range.since}:${range.until}:${range.granularity}:${mode}:${prefix}`}
        projectId={project.id}
        workspaceSlug={workspace.slug}
        initialMetrics={metrics}
        initialUrl={canonical.toString()}
        initialRange={range}
        // oxlint-disable-next-line unicorn/no-null -- Metrics hydration retains the nullable heatmap key when the optional read fails.
        initialHeatmap={heatmap.data ?? null}
        heatmapMode={mode}
        // oxlint-disable-next-line unicorn/no-null -- Metrics hydration serializes the error key on successful reads too.
        heatmapError={heatmap.error ?? null}
      />
    )
  })
}
