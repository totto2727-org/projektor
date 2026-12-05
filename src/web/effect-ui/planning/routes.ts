/// <reference types="effect/ui/html/HtmlServerViteDocument" />

import { Effect, Iterable, Layer, Predicate, Schema } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'

import { HTTP_BAD_REQUEST, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { issueHref, readIssuePage } from '@/effect-ui/issues/data.ts'
import { projectHref } from '@/effect-ui/projects/paths.ts'
import { SprintListModeSchema } from '@/features/planning/input-schemas.ts'
import type { PageFailure, RequestServices } from '@/request.ts'
import { ScopeError } from '@/server/errors.ts'

import { planningCommands } from './commands.ts'
import { EPICS, METRICS, PLANNING_PAGE_SIZE, planningHref, SPRINTS } from './contract.ts'
import { EpicsPage } from './epics-page.ts'
import { planningPicker, render, reportPlanning, staticSsr } from './frame.ts'
import type { NativeDocument, PlanningMarkup, PlanningPath, PlanningResponse, RouteLayer } from './frame.ts'
import { metrics } from './metrics.ts'
import type { ProjectFrame } from './navigation.ts'
import { epicLookups, readSprints } from './reads.ts'
import { planningProjects, planningRead, projectTarget } from './scope.ts'
import { SprintsPage } from './sprints-page.ts'

const decodeMode = Schema.decodeEffect(Schema.String.pipe(Schema.decodeTo(SprintListModeSchema)))
type SelectedRead = Extract<Effect.Success<typeof planningRead>, { kind: 'project' }>
type PlanningRead = Effect.Effect<PlanningMarkup, PageFailure, RequestServices>

const frame = ({ selection }: SelectedRead): typeof ProjectFrame.Type => {
  const { project, workspace } = selection
  return {
    target: projectTarget(selection),
    projectName: project.name,
    projectHref: projectHref({ id: project.id, slug: project.slug ?? undefined, workspaceSlug: workspace.slug }),
  }
}

const issueQuery = (project: string, fields: Record<string, string | undefined | null>): URLSearchParams => {
  const query = new URLSearchParams({ project, limit: String(PLANNING_PAGE_SIZE) })
  Iterable.forEach(Object.entries(fields), ([key, value]) => {
    if (isNonEmptyText(value)) {
      query.set(key, value)
    }
  })
  return query
}

const sprints = Effect.gen(function* () {
  const resolved = yield* planningRead
  const { url } = resolved
  if (resolved.kind === 'picker') {
    return yield* planningPicker('Sprints', planningProjects(resolved.projects, SPRINTS, url))
  }
  const { selection, input, canWrite } = resolved
  const { project, workspace } = selection
  const projectFrame = frame(resolved)
  const mode = yield* decodeMode(url.searchParams.get('status') ?? 'all').pipe(
    Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Invalid sprint status view.')),
  )
  const rows = yield* readSprints(input, selection)
  const sprintId = url.searchParams.get('sprintId')
  const sprint = isNonEmptyText(sprintId) ? rows.find((row) => row.id === sprintId) : undefined
  if (isNonEmptyText(sprintId) && !sprint) {
    return yield* new ScopeError(HTTP_NOT_FOUND, 'Sprint not found in the selected project.')
  }
  const query = issueQuery(project.id, { sprintId, cursor: url.searchParams.get('cursor') })
  const page = sprint ? yield* readIssuePage(input, workspace, query) : undefined
  const issues =
    page?.items.map((issue) => ({
      id: issue.id,
      title: issue.title,
      href: issueHref({ ...issue, workspaceSlug: workspace.slug }),
      status: issue.status_name ?? 'No status',
    })) ?? []
  const destinations = canWrite ? rows.filter(({ id, status }) => id !== sprint?.id && status !== 'completed') : []
  const next =
    sprint && Predicate.isNotNullish(page?.nextCursor)
      ? planningHref(SPRINTS, projectFrame.target, {
          status: mode,
          sprintId: sprint.id,
          cursor: String(page.nextCursor),
        })
      : undefined
  return yield* HtmlServer.renderToHtml(
    SprintsPage,
    {
      ...projectFrame,
      canWrite,
      mode,
      sprints: mode === 'all' ? rows : rows.filter(({ status }) => status === mode),
      sprint,
      issues,
      destinations,
      next,
    },
    staticSsr,
  )
})

const epics = Effect.gen(function* () {
  const resolved = yield* planningRead
  const { url } = resolved
  if (resolved.kind === 'picker') {
    return yield* planningPicker('Epics', planningProjects(resolved.projects, EPICS, url))
  }
  const { selection, input, canWrite } = resolved
  const { project, workspace } = selection
  const projectFrame = frame(resolved)
  const { epic, statuses } = yield* epicLookups(input, workspace)
  const status = url.searchParams.get('statusId') ?? ''
  const priority = url.searchParams.get('priority') ?? ''
  const query = issueQuery(project.id, {
    statusId: status,
    priority,
    cursor: url.searchParams.get('cursor'),
    includeRollups: '1',
    typeId: epic?.id,
  })
  const page = epic ? yield* readIssuePage(input, workspace, query) : undefined
  const issues =
    page?.items.map((issue) => ({
      id: issue.id,
      title: issue.title,
      href: issueHref({ ...issue, workspaceSlug: workspace.slug }),
      status: issue.status_name ?? 'No status',
      priority: issue.priority,
      progress: issue.rollup ? `${issue.rollup.done} / ${issue.rollup.total} done` : 'No child issue counts',
    })) ?? []
  const next = Predicate.isNotNullish(page?.nextCursor)
    ? planningHref(EPICS, projectFrame.target, { statusId: status, priority, cursor: String(page.nextCursor) })
    : undefined
  return yield* HtmlServer.renderToHtml(
    EpicsPage,
    {
      ...projectFrame,
      available: Predicate.isNotNullish(epic),
      canWrite,
      issues,
      statuses,
      status,
      priority,
      next,
    },
    staticSsr,
  )
})

const pageResponse = (
  document: NativeDocument,
  path: PlanningPath,
  page: PlanningRead,
): PlanningResponse<RequestServices> =>
  Effect.matchEffect(page, {
    onFailure: reportPlanning(document, path),
    onSuccess: (markup) => render(document, markup),
  })

/**
 * Mount native planning reads and forms with the Web host's request-local services.
 *
 * @param {NativeDocument} document The host's native Effect UI document renderer.
 * @returns {RouteLayer} Planning's native HTTP routes.
 */
export const planningRoutes = (document: NativeDocument): RouteLayer => {
  const reads = HttpRouter.addAll([
    HttpRouter.route('GET', SPRINTS, pageResponse(document, SPRINTS, sprints)),
    HttpRouter.route('GET', EPICS, pageResponse(document, EPICS, epics)),
    HttpRouter.route('GET', METRICS, pageResponse(document, METRICS, metrics)),
  ])
  return Layer.merge(reads, planningCommands(document))
}
