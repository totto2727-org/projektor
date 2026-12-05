import { Effect, Predicate } from 'effect'
import type { ReactNode } from 'react'

import { ProjectOverviewSchema, ProjectSummariesSchema } from '#contracts/web-schemas/projects.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { HelpPage } from '@/features/help/help-page.tsx'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'
import {
  checkedPageRead,
  requireAuthenticatedDataSession,
  requireDataProject,
  requireDataWorkspace,
} from '@/server/data-context.ts'
import type { RequestScope } from '@/server/server-context.ts'

import { ProjectLanding } from './project-landing.tsx'
import { ProjectList } from './project-list.tsx'

const readCatalogProjects = (
  scope: RequestScope,
  showArchived: boolean,
): Effect.Effect<RequestScope['projects'], PageFailure, RequestServices> =>
  showArchived
    ? Effect.flatMap(RequestServices, (services) =>
        coreResult(ProjectSummariesSchema, services.core.webProjectCatalog(browserRequest(services.request), true)),
      )
    : Effect.succeed(scope.projects.filter((project) => Predicate.isNullish(project.archived_at)))

export const renderProjects = function renderProjects(
  scope: RequestScope,
  url: URL,
): Effect.Effect<ReactNode, PageFailure, RequestServices> {
  return Effect.gen(function* () {
    yield* checkedPageRead(() => {
      requireAuthenticatedDataSession(scope)
    })
    const showArchived = url.searchParams.get('includeArchived') === 'true'
    const projects = yield* readCatalogProjects(scope, showArchived)
    return <ProjectList initialProjects={projects} memberships={scope.workspaces} showArchived={showArchived} />
  })
}

export const renderOverview = function renderOverview(
  scope: RequestScope,
  _url: URL,
): Effect.Effect<ReactNode, PageFailure, RequestServices> {
  if (scope.selection.kind !== 'project') {
    return Effect.succeed(<p className='text-text-muted'>No project specified.</p>)
  }
  const { project: selected, workspace } = scope.selection
  return Effect.gen(function* () {
    const services = yield* RequestServices
    yield* checkedPageRead(() => {
      requireDataWorkspace(scope, workspace.id)
      requireDataProject(scope, selected.id, workspace.id)
    })
    const value = yield* coreResult(
      ProjectOverviewSchema,
      services.core.webProjectOverview(browserRequest(services.request), workspace.id, selected.id),
    )
    return (
      <ProjectLanding
        initialProject={value.project}
        initialIssues={value.issues}
        initialWiki={value.wiki}
        initialFlow={value.flow}
        workspaceSlug={workspace.slug}
        canEdit={workspace.role === 'owner' || workspace.role === 'admin'}
      />
    )
  })
}

export const renderHelp = function renderHelp(): Effect.Effect<ReactNode> {
  return Effect.succeed(<HelpPage />)
}
