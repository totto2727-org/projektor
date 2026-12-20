import { Array, Effect, Layer, Predicate } from 'effect'
import { HttpRouter, HttpServerResponse } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import type { document as viteDocument } from 'virtual:effect/ui/document'

import { ScopeError } from '#contracts/errors.ts'
import { HTTP_FORBIDDEN, HTTP_INTERNAL_SERVER_ERROR, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { ProjectOverviewSchema, ProjectSummariesSchema } from '#contracts/web-schemas/projects.ts'
import { loadBrand } from '@/brand.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'
import {
  checkedPageRead,
  requireAuthenticatedDataSession,
  requireDataProject,
  requireDataWorkspace,
} from '@/server/data-context.ts'

import { ProjectCatalog } from './catalog.ts'
import type { ProjectCatalogProps } from './catalog.ts'
import { ProjectCommands } from './commands.ts'
import { ProjectOverview } from './overview.ts'
import { projectHref } from './paths.ts'

const PRIVATE = { 'cache-control': 'private, no-store' }
const EMPTY_QUERY = 0

const loadCatalog: Effect.Effect<typeof ProjectCatalogProps.Type, PageFailure, RequestServices> = Effect.gen(
  function* () {
    const services = yield* RequestServices
    const scope = yield* services.scope()
    yield* checkedPageRead(() => {
      requireAuthenticatedDataSession(scope)
    })
    if (scope.selection.kind === 'selection-required') {
      return yield* new ScopeError(HTTP_FORBIDDEN, 'The workspace is not accessible.')
    }
    const includeArchived = services.url.searchParams.get('includeArchived') === 'true'
    const archivedQuery = new URLSearchParams(services.url.search)
    if (includeArchived) {
      archivedQuery.delete('includeArchived')
    } else {
      archivedQuery.set('includeArchived', 'true')
    }
    const source = includeArchived
      ? yield* coreResult(
          ProjectSummariesSchema,
          services.core.webProjectCatalog(browserRequest(services.request), true),
        )
      : scope.projects.filter((project) => Predicate.isNullish(project.archived_at))
    const { selection } = scope
    const workspace = selection.kind === 'project' || selection.kind === 'workspace' ? selection.workspace : undefined
    const visible = workspace ? source.filter((project) => project.workspace_id === workspace.id) : source
    const writable = scope.workspaces.filter(
      ({ role, id }) => (role === 'admin' || role === 'owner') && (!workspace || id === workspace.id),
    )
    const projects = visible.map((project) => {
      const card = {
        id: project.id,
        name: project.name,
        key: project.key,
        workspaceName: project.workspace_name,
        href: projectHref({ id: project.id, slug: project.slug, workspaceSlug: project.workspace_slug }),
        archived: Predicate.isNotNullish(project.archived_at),
        openIssues: project.open_issue_count,
      }
      const { description } = project
      return Predicate.isNullish(description) ? card : Object.assign(card, { description })
    })
    const brand = yield* loadBrand(services.env, scope, services.request)
    const archivedHref = archivedQuery.size === EMPTY_QUERY ? '/' : `/?${archivedQuery}`
    return { brand, projects, writable, includeArchived, archivedHref }
  },
)

const catalogResponse = (
  document: typeof viteDocument,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices> =>
  Effect.gen(function* () {
    const props = yield* loadCatalog
    const rendered = yield* HtmlServer.renderToHtml(ProjectCatalog, props, { includeProps: true })
    if (Array.isReadonlyArrayNonEmpty(rendered.failures)) {
      yield* Effect.logError('Projektor project catalog failed to render.', rendered.failures)
      return HttpServerResponse.text('Unable to render projects.', {
        status: HTTP_INTERNAL_SERVER_ERROR,
        headers: PRIVATE,
      })
    }
    return HttpServerResponse.html(document(rendered)).pipe(HttpServerResponse.setHeaders(PRIVATE))
  }).pipe(
    Effect.matchEffect({
      onFailure: ({ status }) =>
        Effect.succeed(HttpServerResponse.text('Unable to load projects.', { status, headers: PRIVATE })),
      onSuccess: Effect.succeed,
    }),
  )

export const projectCatalogRoutes = (
  document: typeof viteDocument,
): Layer.Layer<never, never, HttpRouter.HttpRouter | HttpRouter.Request<'Requires', RequestServices>> =>
  Layer.merge(HttpRouter.add('GET', '/', catalogResponse(document)), ProjectCommands)

const overviewResponse = (
  document: typeof viteDocument,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices | HttpRouter.RouteContext> =>
  Effect.gen(function* () {
    const services = yield* RequestServices
    const { projectSlug } = yield* HttpRouter.params
    const scope = yield* services.scope({ requireProject: true, projectHint: projectSlug })
    yield* checkedPageRead(() => {
      requireAuthenticatedDataSession(scope)
    })
    const { selection } = scope
    if (selection.kind !== 'project') {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'The project is not accessible.')
    }
    const { workspace, project } = selection
    yield* checkedPageRead(() => {
      requireDataWorkspace(scope, workspace.id)
      requireDataProject(scope, project.id, workspace.id)
    })
    const overview = yield* coreResult(
      ProjectOverviewSchema,
      services.core.webProjectOverview(browserRequest(services.request), workspace.id, project.id),
    )
    const canEdit =
      (workspace.role === 'owner' || workspace.role === 'admin') && scope.user.email !== 'public-viewer@projektor.local'
    const brand = yield* loadBrand(services.env, scope, services.request)
    const rendered = yield* HtmlServer.renderToHtml(ProjectOverview, {
      overview,
      workspace: workspace.slug,
      canEdit,
      brand,
    })
    if (Array.isReadonlyArrayNonEmpty(rendered.failures)) {
      yield* Effect.logError('Projektor project overview failed to render.', rendered.failures)
      return HttpServerResponse.text('Unable to render the project.', {
        status: HTTP_INTERNAL_SERVER_ERROR,
        headers: PRIVATE,
      })
    }
    return HttpServerResponse.html(document(rendered)).pipe(HttpServerResponse.setHeaders(PRIVATE))
  }).pipe(
    Effect.matchEffect({
      onFailure: ({ status }) =>
        Effect.succeed(HttpServerResponse.text('Unable to load the project.', { status, headers: PRIVATE })),
      onSuccess: Effect.succeed,
    }),
  )

export const projectOverviewRoutes = (
  document: typeof viteDocument,
): Layer.Layer<never, never, HttpRouter.HttpRouter | HttpRouter.Request<'Requires', RequestServices>> =>
  Layer.merge(
    HttpRouter.add('GET', '/projects/view', overviewResponse(document)),
    HttpRouter.add('GET', '/projects/view/:projectSlug', overviewResponse(document)),
  )
